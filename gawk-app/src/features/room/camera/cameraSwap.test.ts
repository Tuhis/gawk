// Front ⇄ back, end to end on this side of the wire (R89 CM6, docs/93 §9):
// the real CameraController driving the real CameraPublisher over a fake
// session and a fake encoder. Switching swaps the track inside the one
// publisher session, and the encoder is reconfigured from the first
// VideoFrame of the new track — its size taken from that frame, never from
// getSettings() — so the broadcast ID and the roster entry do not change.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const connectWebTransport = vi.fn();

vi.mock('../../../transport/connection', async (importActual) => ({
  ...(await importActual<typeof import('../../../transport/connection')>()),
  connectWebTransport: (...args: unknown[]) => connectWebTransport(...args),
  readDatagrams: () => new Promise(() => {}),
  DatagramSender: class {
    close() {}
    send() {
      return Promise.resolve('sent');
    }
  },
}));

interface FakeEncoder {
  config: { width: number; height: number };
  encoded: unknown[];
  disposed: number;
}
const encoders: FakeEncoder[] = [];

vi.mock('../../../media/encoder', () => ({
  Encoder: class {
    config: FakeEncoder['config'];
    encoded: unknown[] = [];
    disposed = 0;
    constructor(config: FakeEncoder['config']) {
      this.config = config;
      encoders.push(this);
    }
    async configure() {
      return { codec: 'avc1.42E01F', variantLabel: 'fake', acceleration: 'software', ...this.config };
    }
    encode(frame: unknown) {
      this.encoded.push(frame);
      return true;
    }
    dispose() {
      this.disposed++;
    }
  },
}));

import type { CameraCaptureLike, CameraChoice, CameraFacing } from '../../../media/camera';
import { CameraPublisher } from '../../../transport/camera-publisher';
import { ROOM_CAP_CAMERA, encodeResumeToken } from '../../../transport/wire';
import { CameraController, type CameraRoomInfo } from './cameraController';

// Golden BroadcastAnnounce for ID K7XQ2M.
const ANNOUNCE = new Uint8Array([0x01, 0x03, 0x06, 0x4b, 0x37, 0x58, 0x51, 0x32, 0x4d]);

function fakeWT() {
  let uni!: ReadableStreamDefaultController<ReadableStream<Uint8Array>>;
  const incomingUnidirectionalStreams = new ReadableStream<ReadableStream<Uint8Array>>({
    start(c) {
      uni = c;
    },
  });
  const close = vi.fn();
  return {
    close,
    wt: {
      closed: new Promise(() => {}),
      incomingUnidirectionalStreams,
      datagrams: { maxDatagramSize: 1200 },
      close,
      createUnidirectionalStream: async () => ({
        getWriter: () => ({ write: async () => {}, close: async () => {}, abort: async () => {} }),
      }),
    },
    push: (msg: Uint8Array) =>
      uni.enqueue(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(msg);
            c.close();
          },
        }),
      ),
  };
}

// What the browser would say about each track. Wrong on purpose (CLAUDE.md:
// Chrome's getSettings() has disagreed with the frames it delivers), and
// counted: nothing on the encode path may ask.
const getSettings = vi.fn(() => ({ width: 1920, height: 1080 }));

class FakeCapture implements CameraCaptureLike {
  stream = { getVideoTracks: () => [{ getSettings }] } as unknown as MediaStream;
  deviceId = 'phone-cam';
  facing: CameraFacing;
  stopped = 0;
  onFrame: ((f: VideoFrame) => void) | null = null;
  constructor(choice: CameraChoice) {
    this.facing = choice.facing ?? 'user';
  }
  async startFrames(onFrame: (f: VideoFrame) => void) {
    this.onFrame = onFrame;
  }
  onEnded() {}
  stop() {
    this.stopped++;
  }
}

function frame(width: number, height: number, timestamp: number) {
  return { displayWidth: width, displayHeight: height, codedWidth: width, codedHeight: height, timestamp, close: vi.fn() };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  connectWebTransport.mockReset();
  encoders.length = 0;
  getSettings.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('switching front and back (CM6)', () => {
  it('reconfigures the encoder from the new track’s first frame, with no CameraStart, no CameraStop and no new publisher session', async () => {
    const session = fakeWT();
    connectWebTransport.mockResolvedValue(session.wt);
    const sent: string[] = [];
    const attached: string[] = [];
    const captures: FakeCapture[] = [];
    const room: CameraRoomInfo = {
      status: 'joined',
      capable: true,
      caps: ROOM_CAP_CAMERA,
      states: 1,
      connection: 1,
      yourId: 7,
      ownCameraId: null,
    };
    const ctrl = new CameraController(
      {
        sendStart: () => (sent.push('start'), true),
        sendAttach: (id) => (sent.push('attach'), attached.push(id), true),
        sendStop: () => (sent.push('stop'), true),
        room: () => room,
        openCamera: async (choice) => {
          const c = new FakeCapture(choice);
          captures.push(c);
          return c;
        },
        listCameras: async () => [],
        createPublisher: (ticketHex, cb) =>
          new CameraPublisher({ serverUrl: 'https://relay.test:4433', connectOpts: { certHashHex: 'ab' }, ticketHex }, cb),
        onChange: () => {},
      },
      { facing: 'user' },
    );

    void ctrl.turnOn();
    await tick();
    ctrl.onTicket(new Uint8Array(16).fill(1), new Uint8Array([0xab]));
    await tick();
    session.push(ANNOUNCE);
    session.push(encodeResumeToken(new Uint8Array(16).fill(0xa5)));
    await tick();
    expect(ctrl.getState()).toMatchObject({ state: 'on', facing: 'user' });
    expect(attached).toEqual(['K7XQ2M']);

    // The front camera, landscape.
    captures[0].onFrame!(frame(1280, 720, 9_000_000) as unknown as VideoFrame);
    await tick();
    captures[0].onFrame!(frame(1280, 720, 9_040_000) as unknown as VideoFrame);
    expect(encoders).toHaveLength(1);
    expect(encoders[0].config).toMatchObject({ width: 1280, height: 720 });

    ctrl.switchFacing();
    await tick();
    expect(captures).toHaveLength(2);
    expect(captures[0].stopped).toBe(1);
    expect(ctrl.getState()).toMatchObject({ state: 'on', facing: 'environment' });
    // Nothing is configured for the new track until it has delivered a frame.
    expect(encoders).toHaveLength(1);

    // The back camera: another shape, and a clock that starts over.
    const first = frame(480, 640, 0);
    captures[1].onFrame!(first as unknown as VideoFrame);
    await tick();
    expect(encoders).toHaveLength(2);
    expect(encoders[0].disposed).toBe(1);
    expect(encoders[1].config).toMatchObject({ width: 480, height: 640 }); // the frame's, not getSettings()'s 1920×1080
    expect(encoders[1].encoded).toEqual([first]); // and that frame is its first input
    expect(getSettings).not.toHaveBeenCalled();

    // One publisher session, one broadcast, one roster entry.
    expect(connectWebTransport).toHaveBeenCalledTimes(1);
    expect(session.close).not.toHaveBeenCalled();
    expect(sent).toEqual(['start', 'attach']);
    expect(attached).toEqual(['K7XQ2M']);

    // Back to the front: the same size as the back camera this time.
    ctrl.switchFacing();
    await tick();
    const again = frame(480, 640, 0);
    captures[2].onFrame!(again as unknown as VideoFrame);
    await tick();
    expect(encoders).toHaveLength(3);
    expect(encoders[2].encoded).toEqual([again]);
    expect(connectWebTransport).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(['start', 'attach']);

    ctrl.dispose();
  });
});
