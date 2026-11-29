// The room camera's lifecycle against fakes (R89 CM3, docs/93 D6, D7, D25,
// §5.3): capture → ticket → publish → attach, every way it ends, and the
// release of the camera track and the publisher session on every path.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CameraCaptureError, type CameraCaptureLike, type CameraChoice, type CameraFacing } from '../../../media/camera';
import type { CameraPublisherCallbacks, CameraPublisherLike } from '../../../transport/camera-publisher';
import {
  CLOSE_CODE_BROADCAST_ENDED,
  CLOSE_CODE_TERMINATED_BY_OPERATOR,
  ROOM_CAP_CAMERA,
  ROOM_COMMAND_CAMERA_ATTACH,
  ROOM_COMMAND_CAMERA_START,
  ROOM_REJECT_BAD_PROOF,
  ROOM_REJECT_FORBIDDEN,
  ROOM_REJECT_LIMIT,
  ROOM_REJECT_NOT_FOUND,
  ROOM_REJECT_UNAVAILABLE,
  ROOM_REJECT_UNSUPPORTED,
} from '../../../transport/wire';
import {
  CAMERA_ATTACH_RETRY_MS,
  CAMERA_ATTACH_TIMEOUT_MS,
  CAMERA_PUBLISH_TICKET_MS,
  CAMERA_DELIST_GRACE_MS,
  CAMERA_ENDED_WAIT_MS,
  CAMERA_RETRY_DELAYS_MS,
  CAMERA_STABLE_MS,
  CAMERA_TICKET_TIMEOUT_MS,
  CameraController,
  type CameraRoomInfo,
  type CameraViewState,
} from './cameraController';

class FakeCapture implements CameraCaptureLike {
  stream = { id: `stream-${++streams}` } as unknown as MediaStream;
  deviceId: string | null;
  facing: CameraFacing | null;
  stopped = 0;
  onFrame: ((f: VideoFrame) => void) | null = null;
  ended: (() => void) | null = null;
  framesFail: Error | null = null;
  constructor(choice: CameraChoice) {
    this.deviceId = choice.deviceId ?? 'default-cam';
    this.facing = phone ? (choice.facing ?? 'user') : null;
  }
  async startFrames(onFrame: (f: VideoFrame) => void) {
    if (this.framesFail) throw this.framesFail;
    this.onFrame = onFrame;
  }
  onEnded(cb: () => void) {
    this.ended = cb;
  }
  stop() {
    this.stopped++;
  }
}

class FakePublisher implements CameraPublisherLike {
  ticketHex: string;
  cb: CameraPublisherCallbacks;
  frames: VideoFrame[] = [];
  closes: boolean[] = [];
  starts = 0;
  trackChanges: number[] = [];
  startResult: Promise<void>;
  constructor(ticketHex: string, cb: CameraPublisherCallbacks) {
    this.ticketHex = ticketHex;
    this.cb = cb;
    this.startResult = publishFail ? Promise.reject(publishFail) : Promise.resolve();
    this.startResult.catch(() => {});
  }
  start() {
    this.starts++;
    return this.startResult;
  }
  pushFrame(frame: VideoFrame) {
    this.frames.push(frame);
  }
  trackChanged() {
    // Recorded with how many frames had been pushed before it.
    this.trackChanges.push(this.frames.length);
  }
  close(end: boolean) {
    this.closes.push(end);
  }
}

let streams = 0;
let phone = false;
let publishFail: Error | null = null;
let captureFail: Error | null = null;
let captureHold: Promise<void> | null = null;

interface Rig {
  ctrl: CameraController;
  room: CameraRoomInfo;
  sent: string[];
  attaches: { id: string; token: string; nonce: Uint8Array }[];
  captures: FakeCapture[];
  opened: CameraChoice[];
  publishers: FakePublisher[];
  states: CameraViewState[];
  forgot: number;
  // Whether the room session can carry a command right now.
  connected: boolean;
}

function rig(initial: CameraChoice = {}): Rig {
  const r: Rig = {
    ctrl: null as unknown as CameraController,
    room: { status: 'joined', capable: true, caps: CAPS, states: 1, connection: 1, yourId: 7, ownCameraId: null },
    sent: [],
    attaches: [],
    captures: [],
    opened: [],
    publishers: [],
    states: [],
    forgot: 0,
    connected: true,
  };
  const send = (what: string) => {
    if (!r.connected) return false;
    r.sent.push(what);
    return true;
  };
  r.ctrl = new CameraController(
    {
      sendStart: () => send('start'),
      sendAttach: (id, token, nonce) => {
        if (!send('attach')) return false;
        r.attaches.push({ id, token, nonce });
        return true;
      },
      sendStop: () => send('stop'),
      room: () => r.room,
      openCamera: async (choice) => {
        r.opened.push(choice);
        if (captureHold) await captureHold;
        // failDefaultToo = false: only a named device fails, the default opens.
        if (captureFail && (choice.deviceId || failDefaultToo)) throw captureFail;
        const c = new FakeCapture(choice);
        r.captures.push(c);
        return c;
      },
      listCameras: async () => [{ deviceId: 'default-cam', label: 'Camera' }],
      createPublisher: (ticketHex, cb) => {
        const p = new FakePublisher(ticketHex, cb);
        r.publishers.push(p);
        return p;
      },
      onChange: (s) => r.states.push(s),
      forgetDevice: () => {
        r.forgot++;
      },
    },
    initial,
  );
  return r;
}

let failDefaultToo = true;
const CAPS = ROOM_CAP_CAMERA;
const NONCE = new Uint8Array(16).fill(9);
const TICKET = new Uint8Array([0xab, 0xcd, 0x01]);
const flush = () => vi.advanceTimersByTimeAsync(0);
const state = (r: Rig) => r.ctrl.getState();
const frame = () => ({ close: vi.fn() }) as unknown as VideoFrame;

// turnOn through to 'on': capture, ticket, publish, minted, attached.
async function on(r: Rig, id = 'CAM001'): Promise<FakePublisher> {
  void r.ctrl.turnOn();
  await flush();
  r.ctrl.onTicket(NONCE, TICKET);
  await flush();
  const p = r.publishers[r.publishers.length - 1];
  p.cb.onMinted(id, 'aa'.repeat(16));
  return p;
}

beforeEach(() => {
  vi.useFakeTimers();
  streams = 0;
  phone = false;
  publishFail = null;
  captureFail = null;
  captureHold = null;
  failDefaultToo = true;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('CameraController: turning on and off', () => {
  it('opens the camera first, then asks for a ticket, publishes with it and attaches the minted broadcast', async () => {
    const r = rig();
    void r.ctrl.turnOn();
    expect(state(r).state).toBe('starting');
    expect(r.sent).toEqual([]); // the ticket waits for the camera (a prompt can outlast it)
    await flush();
    expect(r.captures).toHaveLength(1);
    expect(r.sent).toEqual(['start']);
    expect(state(r).localStream).toBe(r.captures[0].stream);

    r.ctrl.onTicket(NONCE, TICKET);
    await flush();
    expect(r.publishers).toHaveLength(1);
    expect(r.publishers[0].ticketHex).toBe('abcd01');
    expect(state(r).state).toBe('starting');

    r.publishers[0].cb.onMinted('CAM001', 'aa'.repeat(16));
    expect(r.attaches).toEqual([{ id: 'CAM001', token: 'aa'.repeat(16), nonce: NONCE }]);
    expect(state(r).state).toBe('on');
  });

  it('feeds the camera frames to the publisher, and closes a frame nobody takes', async () => {
    const r = rig();
    void r.ctrl.turnOn();
    await flush();
    const early = frame();
    r.captures[0].onFrame!(early);
    expect(early.close).toHaveBeenCalled(); // no publisher yet
    r.ctrl.onTicket(NONCE, TICKET);
    await flush();
    const f = frame();
    r.captures[0].onFrame!(f);
    expect(r.publishers[0].frames).toEqual([f]);
  });

  it('toggle off closes the publisher with 4014, sends CameraStop and stops the track', async () => {
    const r = rig();
    const p = await on(r);
    r.ctrl.turnOff();
    expect(p.closes).toEqual([true]); // true = close code 4014
    expect(r.sent).toEqual(['start', 'attach', 'stop']);
    expect(r.captures[0].stopped).toBe(1);
    expect(state(r)).toMatchObject({ state: 'off', reason: null, localStream: null });
  });

  it('camera on again is a new ticket and a new broadcast', async () => {
    const r = rig();
    await on(r, 'CAM001');
    r.ctrl.turnOff();
    await on(r, 'CAM002');
    expect(r.publishers).toHaveLength(2);
    expect(r.captures).toHaveLength(2);
    expect(r.attaches.map((a) => a.id)).toEqual(['CAM001', 'CAM002']);
  });

  it('does nothing in a room without cameras or before the room is joined', async () => {
    const r = rig();
    r.room = { ...r.room, capable: false };
    await r.ctrl.turnOn();
    r.room = { ...r.room, capable: true, status: 'waiting' };
    await r.ctrl.turnOn();
    expect(r.opened).toEqual([]);
    expect(state(r).state).toBe('off');
  });

  it('turnOff while the camera is still opening stops the stream that arrives', async () => {
    const r = rig();
    let open!: () => void;
    captureHold = new Promise<void>((res) => (open = res));
    void r.ctrl.turnOn();
    await flush();
    r.ctrl.turnOff();
    open();
    await flush();
    expect(r.captures[0].stopped).toBe(1);
    expect(r.sent).toEqual([]); // no ticket was ever asked for, so no CameraStop either
    expect(state(r).state).toBe('off');
  });

  it('dispose releases the publisher and the track', async () => {
    const r = rig();
    const p = await on(r);
    r.ctrl.dispose();
    expect(p.closes).toEqual([true]);
    expect(r.captures[0].stopped).toBe(1);
  });
});

describe('CameraController: typed failures', () => {
  it.each([
    ['NotAllowedError', 'denied'],
    ['NotFoundError', 'no-device'],
    ['NotReadableError', 'in-use'],
  ] as const)('a camera that fails with %s is failed/%s and asks the relay for nothing', async (name, reason) => {
    const r = rig();
    captureFail = new CameraCaptureError(reason, Object.assign(new Error('nope'), { name }));
    await r.ctrl.turnOn();
    expect(state(r)).toMatchObject({ state: 'failed', reason, localStream: null });
    expect(r.sent).toEqual([]);
    expect(r.publishers).toEqual([]);
  });

  it('a remembered camera that is gone is forgotten and the default one opened', async () => {
    const r = rig({ deviceId: 'old-cam' });
    captureFail = new CameraCaptureError('no-device', new Error('gone'));
    failDefaultToo = false;
    await r.ctrl.turnOn();
    await flush();
    expect(r.opened).toEqual([{ deviceId: 'old-cam' }, {}]);
    expect(r.forgot).toBe(1);
    expect(r.sent).toEqual(['start']);
  });

  it('frames that cannot start stop the track', async () => {
    const r = rig();
    const orig = FakeCapture.prototype.startFrames;
    FakeCapture.prototype.startFrames = async () => {
      throw new Error('no rVFC');
    };
    try {
      await r.ctrl.turnOn();
    } finally {
      FakeCapture.prototype.startFrames = orig;
    }
    expect(state(r)).toMatchObject({ state: 'failed', reason: 'capture' });
    expect(r.captures[0].stopped).toBe(1);
  });

  it.each([
    [ROOM_REJECT_UNSUPPORTED, 'unsupported'],
    [ROOM_REJECT_FORBIDDEN, 'forbidden'],
    [ROOM_REJECT_LIMIT, 'limit'],
    [ROOM_REJECT_UNAVAILABLE, 'unavailable'],
  ] as const)('CameraStart rejected with %i is failed/%s, and the track is released', async (reject, reason) => {
    const r = rig();
    void r.ctrl.turnOn();
    await flush();
    r.ctrl.onRejected(ROOM_COMMAND_CAMERA_START, reject, 'no');
    expect(state(r)).toMatchObject({ state: 'failed', reason, localStream: null });
    expect(r.captures[0].stopped).toBe(1);
    expect(r.sent).toEqual(['start']); // no CameraStop: nothing is on the roster
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.sent).toEqual(['start']); // and never asked again
  });

  it('an encoder that cannot be configured is failed/encoder and takes the camera off the roster', async () => {
    const r = rig();
    const p = await on(r);
    p.cb.onGone({ kind: 'encoder', message: 'No codec' });
    expect(state(r)).toMatchObject({ state: 'failed', reason: 'encoder' });
    expect(r.captures[0].stopped).toBe(1);
    expect(r.sent[r.sent.length - 1]).toBe('stop');
  });

  it('a camera unplugged while on is failed/no-device and closes the publisher', async () => {
    const r = rig();
    const p = await on(r);
    r.captures[0].ended!();
    expect(state(r)).toMatchObject({ state: 'failed', reason: 'no-device' });
    expect(p.closes).toEqual([true]);
    expect(r.sent[r.sent.length - 1]).toBe('stop');
  });

  it('an unanswered CameraStart is asked again, and after the retries the camera is failed/lost', async () => {
    const r = rig();
    void r.ctrl.turnOn();
    await flush();
    // Every start goes unanswered: the first, then one per retry delay.
    for (let i = 0; i < CAMERA_RETRY_DELAYS_MS.length + 1; i++) {
      await vi.advanceTimersByTimeAsync(CAMERA_TICKET_TIMEOUT_MS + 3_000);
    }
    expect(r.sent.filter((s) => s === 'start')).toHaveLength(CAMERA_RETRY_DELAYS_MS.length + 1);
    expect(state(r)).toMatchObject({ state: 'failed', reason: 'lost' });
    expect(r.captures[0].stopped).toBe(1);
    expect(r.sent[r.sent.length - 1]).toBe('stop');
  });

  it('a publisher that never gets its ID is closed and a new ticket asked for', async () => {
    const r = rig();
    void r.ctrl.turnOn();
    await flush();
    r.ctrl.onTicket(NONCE, TICKET);
    await vi.advanceTimersByTimeAsync(CAMERA_ATTACH_TIMEOUT_MS);
    expect(r.publishers[0].closes).toEqual([true]);
    expect(r.sent).toEqual(['start', 'start']);
  });

  it('a refused publish dial asks for a new ticket at once', async () => {
    const r = rig();
    publishFail = new Error('refused');
    void r.ctrl.turnOn();
    await flush();
    r.ctrl.onTicket(NONCE, TICKET);
    await flush();
    expect(r.sent).toEqual(['start', 'start']);
    expect(r.publishers[0].closes).toEqual([true]);
    expect(state(r).state).toBe('starting');
  });

  // The refusal of CONNECT /publish?camera= is an HTTP status the browser
  // cannot read, and the ticket's nonce may be spent already (the home
  // consumes it before the broadcast is minted, docs/93 §5.2 step 2).
  it('a failed publish dial is never dialled again with the same ticket: a new CameraStart each time, then failed/no-publish', async () => {
    const r = rig();
    publishFail = new Error('refused');
    void r.ctrl.turnOn();
    await flush();
    for (let i = 0; i <= CAMERA_RETRY_DELAYS_MS.length; i++) {
      r.ctrl.onTicket(new Uint8Array(16).fill(i), new Uint8Array([i]));
      await flush();
      if (i < CAMERA_RETRY_DELAYS_MS.length) await vi.advanceTimersByTimeAsync(CAMERA_RETRY_DELAYS_MS[i]);
    }
    // One dial per ticket, each ticket its own CameraStart.
    expect(r.publishers.map((p) => p.ticketHex)).toEqual(['00', '01', '02', '03']);
    expect(r.publishers.every((p) => p.starts === 1)).toBe(true);
    expect(r.sent.filter((c) => c === 'start')).toHaveLength(CAMERA_RETRY_DELAYS_MS.length + 1);
    expect(state(r)).toMatchObject({ state: 'failed', reason: 'no-publish', localStream: null });
    expect(r.captures[0].stopped).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.publishers).toHaveLength(CAMERA_RETRY_DELAYS_MS.length + 1);
  });

  it.each([
    [ROOM_REJECT_FORBIDDEN, 'attach-forbidden'],
    [ROOM_REJECT_BAD_PROOF, 'attach-bad-proof'],
    [ROOM_REJECT_NOT_FOUND, 'attach-not-found'],
  ] as const)(
    'CameraAttach rejected with %i closes the publisher (4014) and starts over with a new ticket; kept up, it is failed/%s',
    async (reject, reason) => {
      const r = rig();
      const p = await on(r);
      r.ctrl.onRejected(ROOM_COMMAND_CAMERA_ATTACH, reject, 'no');
      expect(p.closes).toEqual([true]);
      expect(r.sent).toEqual(['start', 'attach', 'start']);
      expect(state(r).state).toBe('starting');
      expect(r.captures[0].stopped).toBe(0);
      for (let i = 0; i < CAMERA_RETRY_DELAYS_MS.length; i++) {
        r.ctrl.onTicket(NONCE, TICKET);
        await flush();
        const next = r.publishers[r.publishers.length - 1];
        next.cb.onMinted(`CAM4${i}`, 'aa'.repeat(16));
        r.ctrl.onRejected(ROOM_COMMAND_CAMERA_ATTACH, reject, 'no');
        expect(next.closes).toEqual([true]);
        if (i + 1 < CAMERA_RETRY_DELAYS_MS.length) await vi.advanceTimersByTimeAsync(CAMERA_RETRY_DELAYS_MS[i + 1]);
      }
      expect(state(r)).toMatchObject({ state: 'failed', reason, localStream: null });
      expect(r.captures[0].stopped).toBe(1);
    },
  );

  it('CameraAttach rejected as unavailable is sent again on the same publisher, and the camera is on once the roster names it', async () => {
    const r = rig();
    const p = await on(r, 'CAM001');
    r.ctrl.onRejected(ROOM_COMMAND_CAMERA_ATTACH, ROOM_REJECT_UNAVAILABLE, 'holder unreachable');
    expect(p.closes).toEqual([]);
    expect(state(r).state).toBe('starting');
    expect(r.sent).toEqual(['start', 'attach']);
    await vi.advanceTimersByTimeAsync(CAMERA_ATTACH_RETRY_MS);
    expect(r.sent).toEqual(['start', 'attach', 'attach']); // no new CameraStart: the ticket still lives
    expect(r.attaches[1]).toEqual(r.attaches[0]);
    r.room = { ...r.room, ownCameraId: 'CAM001' };
    r.ctrl.onRoomChange();
    expect(state(r).state).toBe('on');
    await vi.advanceTimersByTimeAsync(CAMERA_PUBLISH_TICKET_MS * 2);
    expect(r.sent).toEqual(['start', 'attach', 'attach']);
    expect(p.closes).toEqual([]);
    expect(state(r).state).toBe('on');
  });

  it('CameraAttach unavailable for the whole life of the ticket gives up: failed/attach-unavailable, publisher closed (4014), track released', async () => {
    const r = rig();
    const p = await on(r, 'CAM001');
    for (let t = 0; t < CAMERA_PUBLISH_TICKET_MS; t += CAMERA_ATTACH_RETRY_MS) {
      if (state(r).state === 'failed') break;
      r.ctrl.onRejected(ROOM_COMMAND_CAMERA_ATTACH, ROOM_REJECT_UNAVAILABLE, 'holder unreachable');
      await vi.advanceTimersByTimeAsync(CAMERA_ATTACH_RETRY_MS);
    }
    expect(state(r)).toMatchObject({ state: 'failed', reason: 'attach-unavailable', localStream: null });
    expect(p.closes).toEqual([true]);
    expect(r.captures[0].stopped).toBe(1);
    expect(r.sent.filter((c) => c === 'start')).toHaveLength(1);
    const attaches = r.sent.filter((c) => c === 'attach').length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.sent.filter((c) => c === 'attach')).toHaveLength(attaches);
  });

  it('the relay ending the unattached broadcast while the attach is retried is the same give-up', async () => {
    const r = rig();
    const p = await on(r, 'CAM001');
    r.ctrl.onRejected(ROOM_COMMAND_CAMERA_ATTACH, ROOM_REJECT_UNAVAILABLE, 'holder unreachable');
    p.cb.onGone({ kind: 'closed', closeCode: CLOSE_CODE_BROADCAST_ENDED, cause: 'ended', reason: 'never attached' });
    expect(state(r)).toMatchObject({ state: 'failed', reason: 'attach-unavailable' });
    expect(r.captures[0].stopped).toBe(1);
  });

  it('a CameraAttach rejection with no attach out is ignored', async () => {
    const r = rig();
    void r.ctrl.turnOn();
    await flush();
    r.ctrl.onTicket(NONCE, TICKET);
    await flush();
    r.ctrl.onRejected(ROOM_COMMAND_CAMERA_ATTACH, ROOM_REJECT_FORBIDDEN, 'stale');
    expect(r.publishers[0].closes).toEqual([]);
    expect(state(r).state).toBe('starting');
  });
});

describe('CameraController: a dropped publisher (control session still up)', () => {
  it('asks for a new ticket at once and attaches a NEW broadcast, keeping the same capture', async () => {
    const r = rig();
    const p1 = await on(r, 'CAM001');
    p1.cb.onGone({ kind: 'closed', closeCode: null, cause: 'dropped', reason: 'Connection lost.' });
    // Inside the relay's 10 s grace: immediately.
    expect(r.sent).toEqual(['start', 'attach', 'start']);
    expect(state(r).state).toBe('starting');
    expect(state(r).localStream).toBe(r.captures[0].stream);

    r.ctrl.onTicket(new Uint8Array(16).fill(2), new Uint8Array([0x02]));
    await flush();
    expect(r.publishers).toHaveLength(2);
    // Never a reclaim: the new publisher is built from the new ticket alone.
    expect(r.publishers[1].ticketHex).toBe('02');
    r.publishers[1].cb.onMinted('CAM002', 'bb'.repeat(16));
    expect(r.attaches[1]).toEqual({ id: 'CAM002', token: 'bb'.repeat(16), nonce: new Uint8Array(16).fill(2) });
    expect(state(r).state).toBe('on');
    expect(r.captures).toHaveLength(1);
    expect(r.captures[0].stopped).toBe(0);
  });

  it('gives up after the retries when every new publisher drops too', async () => {
    const r = rig();
    let p = await on(r);
    for (let i = 0; i < CAMERA_RETRY_DELAYS_MS.length; i++) {
      p.cb.onGone({ kind: 'closed', closeCode: null, cause: 'dropped', reason: 'lost' });
      await vi.advanceTimersByTimeAsync(CAMERA_RETRY_DELAYS_MS[i]);
      r.ctrl.onTicket(NONCE, TICKET);
      await flush();
      p = r.publishers[r.publishers.length - 1];
      p.cb.onMinted(`CAM10${i}`, 'aa'.repeat(16));
    }
    p.cb.onGone({ kind: 'closed', closeCode: null, cause: 'dropped', reason: 'lost' });
    expect(state(r)).toMatchObject({ state: 'failed', reason: 'lost' });
    expect(r.captures[0].stopped).toBe(1);
  });

  it('a publisher that stayed up starts the retries over', async () => {
    const r = rig();
    let p = await on(r);
    for (let round = 0; round < CAMERA_RETRY_DELAYS_MS.length + 2; round++) {
      await vi.advanceTimersByTimeAsync(CAMERA_STABLE_MS);
      p.cb.onGone({ kind: 'closed', closeCode: null, cause: 'dropped', reason: 'lost' });
      r.ctrl.onTicket(NONCE, TICKET);
      await flush();
      p = r.publishers[r.publishers.length - 1];
      p.cb.onMinted(`CAM2${round}`, 'aa'.repeat(16));
    }
    expect(state(r).state).toBe('on');
  });

  it('after the moderation notice the camera is ended: no new ticket, no CameraStop, track released', async () => {
    const r = rig();
    const p = await on(r);
    p.cb.onGone({ kind: 'closed', closeCode: CLOSE_CODE_TERMINATED_BY_OPERATOR, cause: 'moderated', reason: 'terminated' });
    expect(state(r)).toMatchObject({ state: 'ended', reason: 'moderated', localStream: null });
    expect(r.captures[0].stopped).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.sent).toEqual(['start', 'attach']);
    expect(r.publishers).toHaveLength(1);
  });
});

// docs/93 §5.2 steps 7 and 8: a camera the relay ended closes its publisher
// with 4000. The close is not a drop and asks for nothing by itself: a new
// camera starts only on the room session's own signals (D6).
describe('CameraController: a camera the relay ended (4000)', () => {
  const ended = { kind: 'closed', closeCode: CLOSE_CODE_BROADCAST_ENDED, cause: 'ended', reason: 'ended by the relay' } as const;

  it('does not re-ticket on the close: not at once, not after the drop path\'s pauses', async () => {
    const r = rig();
    const p = await on(r);
    p.cb.onGone(ended);
    expect(r.sent).toEqual(['start', 'attach']);
    expect(state(r).state).toBe('starting');
    await vi.advanceTimersByTimeAsync(CAMERA_ENDED_WAIT_MS - 1);
    expect(r.sent).toEqual(['start', 'attach']);
    expect(r.publishers).toHaveLength(1);
    expect(r.captures[0].stopped).toBe(0); // the room may still say why
  });

  it('with no signal from the room it ends as failed/relay-ended: track released, no CameraStop', async () => {
    const r = rig();
    const p = await on(r);
    p.cb.onGone(ended);
    await vi.advanceTimersByTimeAsync(CAMERA_ENDED_WAIT_MS);
    expect(state(r)).toMatchObject({ state: 'failed', reason: 'relay-ended', localStream: null });
    expect(r.captures[0].stopped).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.sent).toEqual(['start', 'attach']); // the relay removed the entry itself
  });

  it('the control reconnect that ended it starts a new camera, once', async () => {
    const r = rig();
    const p = await on(r);
    // The relay saw the control session end and closed the camera; this
    // browser notices its control session a moment later.
    p.cb.onGone(ended);
    r.connected = false;
    r.room = { ...r.room, status: 'waiting' };
    r.ctrl.onRoomChange();
    await vi.advanceTimersByTimeAsync(CAMERA_ENDED_WAIT_MS * 3); // a reconnect has its own bound
    expect(state(r).state).toBe('starting');
    expect(r.captures[0].stopped).toBe(0);
    r.connected = true;
    r.room = { ...r.room, status: 'joined', connection: 2, yourId: 4, states: 2 };
    r.ctrl.onRoomChange();
    expect(r.sent).toEqual(['start', 'attach', 'start']);
    r.ctrl.onRoomChange();
    await vi.advanceTimersByTimeAsync(CAMERA_ENDED_WAIT_MS);
    expect(r.sent).toEqual(['start', 'attach', 'start']);
    expect(state(r).state).toBe('starting');
  });

  it('a RoomState without the capability after it leaves the camera off', async () => {
    const r = rig();
    const p = await on(r);
    p.cb.onGone(ended);
    r.room = { ...r.room, capable: false, caps: 0, states: 2 };
    r.ctrl.onRoomChange();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state(r)).toMatchObject({ state: 'off', reason: null, localStream: null });
    expect(r.captures[0].stopped).toBe(1);
    expect(r.sent).toEqual(['start', 'attach']);
  });

  it('a home move that kept the participant ID: the resync RoomState starts a new camera, in either order', async () => {
    // The close first, then the new home's RoomState.
    const r = rig();
    const p = await on(r);
    p.cb.onGone(ended);
    r.room = { ...r.room, states: 2 };
    r.ctrl.onRoomChange();
    expect(r.sent).toEqual(['start', 'attach', 'start']);
    expect(state(r).state).toBe('starting');
    expect(r.captures).toHaveLength(1);

    // The RoomState first, then the close.
    const r2 = rig();
    const p2 = await on(r2);
    r2.room = { ...r2.room, states: 2 };
    r2.ctrl.onRoomChange();
    expect(r2.sent).toEqual(['start', 'attach']); // a resync alone restarts nothing
    p2.cb.onGone(ended);
    expect(r2.sent).toEqual(['start', 'attach', 'start']);
  });

  it('a roster that stopped naming the camera, then the close: a new camera at once', async () => {
    const r = rig();
    const p = await on(r, 'CAM001');
    r.room = { ...r.room, ownCameraId: 'CAM001' };
    r.ctrl.onRoomChange();
    r.room = { ...r.room, ownCameraId: null };
    r.ctrl.onRoomChange();
    p.cb.onGone(ended);
    expect(r.sent).toEqual(['start', 'attach', 'start']);
    await vi.advanceTimersByTimeAsync(CAMERA_DELIST_GRACE_MS * 2);
    expect(r.sent).toEqual(['start', 'attach', 'start']);
  });

  it('a relay that keeps ending the new camera is not followed forever', async () => {
    const r = rig();
    let p = await on(r);
    let states = 1;
    for (let i = 0; i < CAMERA_RETRY_DELAYS_MS.length + 1 && state(r).state !== 'failed'; i++) {
      r.room = { ...r.room, states: ++states };
      r.ctrl.onRoomChange();
      p.cb.onGone(ended);
      if (state(r).state === 'failed') break;
      r.ctrl.onTicket(NONCE, TICKET);
      await flush();
      p = r.publishers[r.publishers.length - 1];
      p.cb.onMinted(`CAM3${i}`, 'aa'.repeat(16));
    }
    expect(state(r)).toMatchObject({ state: 'failed', reason: 'relay-ended' });
    expect(r.captures[0].stopped).toBe(1);
  });

  it('turnOff while waiting for the room sends no CameraStop and leaves no timer', async () => {
    const r = rig();
    const p = await on(r);
    p.cb.onGone(ended);
    r.ctrl.turnOff();
    expect(state(r)).toMatchObject({ state: 'off', reason: null });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state(r).state).toBe('off');
    expect(r.sent).toEqual(['start', 'attach']);
  });
});

describe('CameraController: the room session', () => {
  it('after a control reconnect a camera that was on is closed and started again as a new camera', async () => {
    const r = rig();
    const p1 = await on(r, 'CAM001');
    // The control session drops: nothing can be sent.
    r.connected = false;
    r.room = { ...r.room, status: 'waiting' };
    r.ctrl.onRoomChange();
    expect(state(r).state).toBe('on');
    // Back, as a new participant on a new connection.
    r.connected = true;
    r.room = { status: 'joined', capable: true, caps: CAPS, states: 2, connection: 2, yourId: 11, ownCameraId: null };
    r.ctrl.onRoomChange();
    expect(p1.closes).toEqual([true]);
    expect(r.sent).toEqual(['start', 'attach', 'start']); // no CameraStop: the old participant is gone
    expect(state(r).state).toBe('starting');
    r.ctrl.onTicket(NONCE, new Uint8Array([0x05]));
    await flush();
    r.publishers[1].cb.onMinted('CAM002', 'cc'.repeat(16));
    expect(state(r).state).toBe('on');
    expect(r.captures).toHaveLength(1); // the camera stayed open throughout
  });

  it('a publisher that drops while the control session is down waits for it, then starts a new camera', async () => {
    const r = rig();
    const p1 = await on(r);
    r.connected = false;
    r.room = { ...r.room, status: 'waiting' };
    p1.cb.onGone({ kind: 'closed', closeCode: CLOSE_CODE_BROADCAST_ENDED, cause: 'ended', reason: 'ended by the relay' });
    expect(r.sent).toEqual(['start', 'attach']);
    expect(state(r).state).toBe('starting');
    r.connected = true;
    r.room = { status: 'joined', capable: true, caps: CAPS, states: 2, connection: 2, yourId: 3, ownCameraId: null };
    r.ctrl.onRoomChange();
    expect(r.sent).toEqual(['start', 'attach', 'start']);
  });

  it('a home move (a new participant ID on the same connection) restarts the camera too', async () => {
    const r = rig();
    const p1 = await on(r);
    r.room = { ...r.room, yourId: 1 };
    r.ctrl.onRoomChange();
    expect(p1.closes).toEqual([true]);
    expect(r.sent).toEqual(['start', 'attach', 'start']);
  });

  it('a roster that stops naming this camera restarts it after a short grace, unless the relay closes it first', async () => {
    const r = rig();
    const p1 = await on(r, 'CAM001');
    r.room = { ...r.room, ownCameraId: 'CAM001' };
    r.ctrl.onRoomChange();
    // A new home that kept our participant ID: the roster forgot the camera.
    r.room = { ...r.room, ownCameraId: null };
    r.ctrl.onRoomChange();
    expect(p1.closes).toEqual([]);
    await vi.advanceTimersByTimeAsync(CAMERA_DELIST_GRACE_MS);
    expect(p1.closes).toEqual([true]);
    expect(r.sent).toEqual(['start', 'attach', 'start']);

    // The other order: the relay's own close arrives inside the grace and
    // says why (here: an operator), so nothing is restarted.
    const r2 = rig();
    const p2 = await on(r2, 'CAM009');
    r2.room = { ...r2.room, ownCameraId: 'CAM009' };
    r2.ctrl.onRoomChange();
    r2.room = { ...r2.room, ownCameraId: null };
    r2.ctrl.onRoomChange();
    p2.cb.onGone({ kind: 'closed', closeCode: null, cause: 'moderated', reason: 'terminated' });
    await vi.advanceTimersByTimeAsync(CAMERA_DELIST_GRACE_MS * 2);
    expect(state(r2)).toMatchObject({ state: 'ended', reason: 'moderated' });
    expect(r2.sent).toEqual(['start', 'attach']);
  });

  it('a roster that keeps dropping each new camera is not followed forever: failed/lost', async () => {
    const r = rig();
    let p = await on(r, 'CAM000');
    for (let i = 0; i <= CAMERA_RETRY_DELAYS_MS.length; i++) {
      const id = `CAM00${i}`;
      r.room = { ...r.room, ownCameraId: id };
      r.ctrl.onRoomChange();
      r.room = { ...r.room, ownCameraId: null };
      r.ctrl.onRoomChange();
      await vi.advanceTimersByTimeAsync(CAMERA_DELIST_GRACE_MS);
      if (i === CAMERA_RETRY_DELAYS_MS.length) break;
      expect(state(r).state).toBe('starting');
      r.ctrl.onTicket(NONCE, TICKET);
      await flush();
      p = r.publishers[r.publishers.length - 1];
      p.cb.onMinted(`CAM00${i + 1}`, 'aa'.repeat(16));
    }
    expect(state(r)).toMatchObject({ state: 'failed', reason: 'lost' });
    expect(r.sent.filter((c) => c === 'start')).toHaveLength(CAMERA_RETRY_DELAYS_MS.length + 1);
    expect(r.captures[0].stopped).toBe(1);
  });

  it('a roster that has not listed the new camera yet is not a delisting', async () => {
    const r = rig();
    const p = await on(r, 'CAM001');
    r.ctrl.onRoomChange(); // ownCameraId still null: the attach is not processed yet
    await vi.advanceTimersByTimeAsync(CAMERA_DELIST_GRACE_MS * 2);
    expect(p.closes).toEqual([]);
    expect(state(r).state).toBe('on');
  });

  it('a RoomState that drops the capability closes the publisher and asks for nothing again', async () => {
    const r = rig();
    const p = await on(r);
    r.room = { ...r.room, capable: false };
    r.ctrl.onRoomChange();
    expect(p.closes).toEqual([true]);
    expect(r.captures[0].stopped).toBe(1);
    expect(state(r)).toMatchObject({ state: 'off', localStream: null });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.sent).toEqual(['start', 'attach']); // no CameraStart, no CameraStop

    // The capability comes back: the camera stays off.
    r.room = { ...r.room, capable: true };
    r.ctrl.onRoomChange();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.sent).toEqual(['start', 'attach']);
    expect(state(r).state).toBe('off');
    expect(r.captures).toHaveLength(1);
  });

  it('a RoomState that adds the capability leaves a camera that was never on off', async () => {
    const r = rig();
    r.room = { ...r.room, capable: false };
    r.ctrl.onRoomChange();
    r.room = { ...r.room, capable: true };
    r.ctrl.onRoomChange();
    await flush();
    expect(r.opened).toEqual([]);
    expect(r.sent).toEqual([]);
    expect(state(r).state).toBe('off');
  });

  it('the room ending releases everything', async () => {
    const r = rig();
    const p = await on(r);
    r.connected = false;
    r.room = { ...r.room, status: 'gone' };
    r.ctrl.onRoomChange();
    expect(p.closes).toEqual([true]);
    expect(r.captures[0].stopped).toBe(1);
    expect(state(r).state).toBe('off');
  });

  it('a ticket that arrives unasked, or after turnOff, opens nothing', async () => {
    const r = rig();
    r.ctrl.onTicket(NONCE, TICKET);
    void r.ctrl.turnOn();
    await flush();
    r.ctrl.turnOff();
    r.ctrl.onTicket(NONCE, TICKET);
    await flush();
    expect(r.publishers).toEqual([]);
  });
});

describe('CameraController: choosing a camera', () => {
  it('opens the chosen device on the next start', async () => {
    const r = rig();
    r.ctrl.selectDevice('cam-b');
    expect(state(r).deviceId).toBe('cam-b');
    await on(r);
    expect(r.opened).toEqual([{ deviceId: 'cam-b' }]);
  });

  it('switching front and back swaps the track inside the one publisher session', async () => {
    phone = true;
    const r = rig({ facing: 'user' });
    const p = await on(r, 'CAM001');
    expect(state(r).facing).toBe('user');
    const before = frame();
    r.captures[0].onFrame!(before);
    expect(p.trackChanges).toEqual([]); // the first track is not a change
    r.ctrl.switchFacing();
    // The old track stops first: a phone cannot hold both cameras.
    expect(r.captures[0].stopped).toBe(1);
    await flush();
    expect(r.opened).toEqual([{ facing: 'user' }, { facing: 'environment' }]);
    expect(state(r)).toMatchObject({ state: 'on', facing: 'environment', localStream: r.captures[1].stream });
    // Same publisher: no new ticket, no new attach, no CameraStop, never closed.
    expect(r.publishers).toHaveLength(1);
    expect(p.closes).toEqual([]);
    expect(r.sent).toEqual(['start', 'attach']);
    // The publisher is told of the new track before its first frame, once:
    // that is what rebuilds the encoder from that frame (docs/93 CM6).
    const f = frame();
    const g = frame();
    r.captures[1].onFrame!(f);
    r.captures[1].onFrame!(g);
    expect(p.frames).toEqual([before, f, g]);
    expect(p.trackChanges).toEqual([1]);
    // A late frame of the old track is dropped, not sent.
    const late = frame();
    r.captures[0].onFrame!(late);
    expect(late.close).toHaveBeenCalled();
    expect(p.frames).toEqual([before, f, g]);
    expect(r.sent).toEqual(['start', 'attach']);
  });

  it('a reconnect while a swapped camera is still opening asks for a ticket once the new track is open', async () => {
    const r = rig();
    const p1 = await on(r, 'CAM001');
    let release!: () => void;
    captureHold = new Promise<void>((res) => (release = res));
    r.ctrl.selectDevice('cam-b');
    await flush();
    // The control session comes back as a new participant mid-swap.
    r.room = { status: 'joined', capable: true, caps: CAPS, states: 2, connection: 2, yourId: 11, ownCameraId: null };
    r.ctrl.onRoomChange();
    expect(p1.closes).toEqual([true]);
    expect(r.sent).toEqual(['start', 'attach']); // no capture yet: no ticket yet
    captureHold = null;
    release();
    await flush();
    expect(r.sent).toEqual(['start', 'attach', 'start']);
    r.ctrl.onTicket(NONCE, new Uint8Array([0x05]));
    await flush();
    r.publishers[1].cb.onMinted('CAM002', 'cc'.repeat(16));
    expect(state(r)).toMatchObject({ state: 'on', deviceId: 'cam-b' });
  });

  it('a swap that completes with the publisher up asks for no ticket', async () => {
    const r = rig();
    await on(r, 'CAM001');
    r.ctrl.selectDevice('cam-b');
    await flush();
    await vi.advanceTimersByTimeAsync(CAMERA_TICKET_TIMEOUT_MS);
    expect(r.sent).toEqual(['start', 'attach']);
    expect(r.publishers).toHaveLength(1);
  });

  it('a desktop camera that does not say which way it faces has nothing to switch', async () => {
    const r = rig();
    await on(r);
    r.ctrl.switchFacing();
    await flush();
    expect(r.opened).toHaveLength(1);
  });

  it('a swap that fails turns the camera off with the reason, closing the publisher', async () => {
    const r = rig();
    const p = await on(r);
    captureFail = new CameraCaptureError('in-use', new Error('busy'));
    r.ctrl.selectDevice('cam-b');
    await flush();
    expect(state(r)).toMatchObject({ state: 'failed', reason: 'in-use', localStream: null });
    expect(p.closes).toEqual([true]);
    expect(r.sent[r.sent.length - 1]).toBe('stop');
  });
});
