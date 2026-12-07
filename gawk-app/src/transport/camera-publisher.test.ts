// The camera publisher against a fake session and a fake encoder (R89 CM3,
// docs/93 D5–D7, §5.3): the ticket dial, the encoder configured from the
// first frame, a track swap inside the one session, and every ending
// releasing the session and the encoder.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const connectWebTransport = vi.fn();
const sentDatagrams: { datagrams: Uint8Array[]; tag: unknown }[] = [];
const senders: { close: ReturnType<typeof vi.fn> }[] = [];

vi.mock('./connection', async (importActual) => ({
  ...(await importActual<typeof import('./connection')>()),
  connectWebTransport: (...args: unknown[]) => connectWebTransport(...args),
  readDatagrams: () => new Promise(() => {}),
  DatagramSender: class {
    close = vi.fn();
    constructor() {
      senders.push(this);
    }
    send(datagrams: Uint8Array[], tag: unknown) {
      sentDatagrams.push({ datagrams, tag });
      return Promise.resolve('sent');
    }
  },
}));

interface FakeEncoder {
  config: { width: number; height: number; bitrate: number; framerate: number; codecPreferences: string[] };
  cb: { onEncoded: (f: unknown) => void; onError: (e: Error) => void };
  encoded: unknown[];
  disposed: number;
  // Frames inside the browser's encoder that it has not given back.
  held: number;
}
const encoders: FakeEncoder[] = [];
let configureFail: Error | null = null;

vi.mock('../media/encoder', () => ({
  Encoder: class {
    config: FakeEncoder['config'];
    cb: FakeEncoder['cb'];
    encoded: unknown[] = [];
    disposed = 0;
    held = 0;
    constructor(config: FakeEncoder['config'], cb: FakeEncoder['cb']) {
      this.config = config;
      this.cb = cb;
      encoders.push(this);
    }
    async configure() {
      if (configureFail) throw configureFail;
      return { codec: this.config.codecPreferences[0], variantLabel: 'fake', acceleration: 'software', ...this.config };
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

import {
  CameraPublishError,
  CameraPublisher,
  resetHeldCodecs,
  type CameraPublisherCallbacks,
  type CameraPublisherGone,
  type CameraStats,
} from './camera-publisher';
import { DEFAULT_CODEC_PREFERENCES } from '../media/types';
import { buildPublishUrl } from './broadcaster';
import {
  CLOSE_CODE_BROADCASTER_STOPPED,
  CLOSE_CODE_BROADCAST_ENDED,
  CLOSE_CODE_SERVER_DRAINING,
  CLOSE_CODE_TERMINATED_BY_OPERATOR,
  encodeResumeToken,
  encodeSessionClosing,
  encodeTelemetryEndpoint,
  encodeTelemetryHello,
  peekType,
  TYPE_STREAM_FRAME,
  TYPE_VIDEO_CHUNK,
} from './wire';
import {
  CAP_KEYFRAME_CARRIERS,
  CAP_PARITY_CHUNKS,
  CAP_STRIPED_DELIVERY,
  CAP_STRIPED_DVR,
  CAP_UPLINK_CARRIERS,
  encodeRelayCapabilities,
} from './parity';

// Golden BroadcastAnnounce for ID K7XQ2M.
const ANNOUNCE = new Uint8Array([0x01, 0x03, 0x06, 0x4b, 0x37, 0x58, 0x51, 0x32, 0x4d]);
const TOKEN = new Uint8Array(16).fill(0xa5);

function fakeWT() {
  let resolveClosed!: (info: unknown) => void;
  let rejectClosed!: (e: unknown) => void;
  const closed = new Promise((res, rej) => {
    resolveClosed = res;
    rejectClosed = rej;
  });
  let uni!: ReadableStreamDefaultController<ReadableStream<Uint8Array>>;
  const incomingUnidirectionalStreams = new ReadableStream<ReadableStream<Uint8Array>>({
    start(c) {
      uni = c;
    },
  });
  const keyframeStreams: Uint8Array[][] = [];
  const close = vi.fn((_info?: { closeCode?: number; reason?: string }) => resolveClosed({}));
  const wt = {
    closed,
    incomingUnidirectionalStreams,
    datagrams: { maxDatagramSize: 1200 },
    close,
    createUnidirectionalStream: async () => {
      const chunks: Uint8Array[] = [];
      keyframeStreams.push(chunks);
      return {
        getWriter: () => ({
          write: async (c: Uint8Array) => {
            chunks.push(c);
          },
          close: async () => {},
          abort: async () => {},
        }),
      };
    },
  };
  return {
    wt,
    close,
    keyframeStreams,
    push: (msg: Uint8Array) =>
      uni.enqueue(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(msg);
            c.close();
          },
        }),
      ),
    die: (info: unknown) => resolveClosed(info),
    crash: (e: unknown) => rejectClosed(e),
  };
}

function frame(width: number, height: number, timestamp: number) {
  return { displayWidth: width, displayHeight: height, codedWidth: width, codedHeight: height, timestamp, close: vi.fn() };
}

function publisher() {
  const minted: [string, string][] = [];
  const gone: CameraPublisherGone[] = [];
  const p = new CameraPublisher(
    { serverUrl: 'https://relay.test:4433', connectOpts: { certHashHex: 'ab' }, ticketHex: 'abcd01' },
    { onMinted: (id, token) => minted.push([id, token]), onGone: (g) => gone.push(g) },
  );
  return { p, minted, gone };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  connectWebTransport.mockReset();
  sentDatagrams.length = 0;
  senders.length = 0;
  encoders.length = 0;
  configureFail = null;
  resetHeldCodecs();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the camera publish URL', () => {
  it('is /publish?camera=<ticket>: no reclaim path, no publish secret, no resume token', () => {
    const url = new URL(
      buildPublishUrl('https://relay.test:4433', {
        cameraTicket: 'abcd01',
        // Whatever else the caller holds is not sent with a camera ticket.
        broadcastId: 'K7XQ2M',
        resumeToken: 'ff',
        publishSecret: 's3cret',
      }),
    );
    expect(url.pathname).toBe('/publish');
    expect(url.searchParams.get('camera')).toBe('abcd01');
    expect(url.searchParams.has('secret')).toBe(false);
    expect(url.searchParams.has('resume')).toBe(false);
  });
});

describe('CameraPublisher', () => {
  it('dials with the ticket and reports the minted ID once its resume token is in too', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p, minted } = publisher();
    await p.start();
    const [url, opts, , dial] = connectWebTransport.mock.calls[0];
    expect(new URL(url as string).pathname).toBe('/publish');
    expect(new URL(url as string).searchParams.get('camera')).toBe('abcd01');
    expect(opts).toEqual({ certHashHex: 'ab' });
    // The ticket's nonce is single use: an unanswered dial is not repeated
    // with it, the controller asks for a new ticket instead.
    expect(dial).toEqual({ retry: false });
    fake.push(ANNOUNCE);
    await tick();
    expect(minted).toEqual([]); // the attach proof is not here yet
    fake.push(encodeResumeToken(TOKEN));
    await tick();
    expect(minted).toEqual([['K7XQ2M', 'a5'.repeat(16)]]);
    p.close(true);
  });

  it('configures the encoder from the first frame in hand, at the camera profile', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p } = publisher();
    await p.start();
    expect(encoders).toHaveLength(0); // nothing is configured before a frame exists
    const first = frame(1280, 720, 0);
    p.pushFrame(first as unknown as VideoFrame);
    await tick();
    expect(encoders).toHaveLength(1);
    expect(encoders[0].config).toMatchObject({ width: 1280, height: 720, framerate: 30, bitrate: 1_200_000 });
    expect(encoders[0].encoded).toEqual([first]); // the first frame is the first input
    expect(first.close).toHaveBeenCalled();
    p.close(true);
  });

  it('a camera that delivers 640×480 is encoded at 640×480', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p } = publisher();
    await p.start();
    p.pushFrame(frame(640, 480, 0) as unknown as VideoFrame);
    await tick();
    expect(encoders[0].config).toMatchObject({ width: 640, height: 480, bitrate: 400_000 });
    p.close(true);
  });

  it('a new track is encoded in the same session: the encoder is rebuilt from its first frame', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p, gone } = publisher();
    await p.start();
    p.pushFrame(frame(1280, 720, 0) as unknown as VideoFrame);
    await tick();
    p.pushFrame(frame(1280, 720, 40_000) as unknown as VideoFrame);
    expect(encoders).toHaveLength(1);
    // The back camera, held upright: frames of another shape.
    const swapped = frame(720, 1280, 80_000);
    p.pushFrame(swapped as unknown as VideoFrame);
    await tick();
    expect(encoders).toHaveLength(2);
    expect(encoders[0].disposed).toBe(1);
    expect(encoders[1].config).toMatchObject({ width: 720, height: 1280 });
    expect(encoders[1].encoded).toEqual([swapped]);
    // One session throughout: no second dial, nothing closed, nothing reported.
    expect(connectWebTransport).toHaveBeenCalledTimes(1);
    expect(fake.close).not.toHaveBeenCalled();
    expect(gone).toEqual([]);
    p.close(true);
  });

  it('gates the camera to the profile frame rate', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p } = publisher();
    await p.start();
    p.pushFrame(frame(1280, 720, 0) as unknown as VideoFrame);
    await tick();
    // A 60 fps camera: every 16.7 ms.
    const frames = Array.from({ length: 60 }, (_, i) => frame(1280, 720, Math.round((i + 1) * 16_667)));
    for (const f of frames) p.pushFrame(f as unknown as VideoFrame);
    expect(encoders[0].encoded.length).toBeGreaterThanOrEqual(29);
    expect(encoders[0].encoded.length).toBeLessThanOrEqual(32);
    expect(frames.every((f) => f.close.mock.calls.length === 1)).toBe(true);
    p.close(true);
  });

  it('sends a keyframe on a reliable stream and a delta as datagrams, never on a GOP carrier', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    vi.stubGlobal('performance', { now: () => 1_000 });
    const { p } = publisher();
    await p.start();
    p.pushFrame(frame(1280, 720, 0) as unknown as VideoFrame);
    await tick();
    const chunk = (type: 'key' | 'delta', timestamp: number) => ({
      chunk: {
        type,
        timestamp,
        byteLength: 3,
        copyTo: (d: Uint8Array) => d.set([1, 2, 3]),
      },
      meta: type === 'key' ? { decoderConfig: { codec: 'avc1.42E01F' } } : undefined,
    });
    encoders[0].cb.onEncoded(chunk('key', 0));
    await tick();
    expect(fake.keyframeStreams).toHaveLength(1);
    expect(sentDatagrams.filter((s) => (s.tag as { kind: string }).kind === 'delta')).toHaveLength(0);
    encoders[0].cb.onEncoded(chunk('delta', 33_000));
    await tick();
    const deltas = sentDatagrams.filter((s) => (s.tag as { kind: string }).kind === 'delta');
    expect(deltas).toHaveLength(1);
    expect(deltas[0].tag).toEqual({ kind: 'delta', gop: 1 });
    expect(fake.keyframeStreams).toHaveLength(1); // the delta opened no stream
    p.close(true);
  });

  // docs/93 §5.3: lowest-latency uplink only. The relay gives a camera
  // publisher no carrier bits; if it ever did, they must change nothing.
  it('offers no carrier in its dial and uses none, whatever capabilities the relay advertises', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    vi.stubGlobal('performance', { now: () => 1_000 });
    const { p } = publisher();
    await p.start();
    const url = new URL(connectWebTransport.mock.calls[0][0] as string);
    // The ticket and who the client is; nothing that asks for a delivery mode.
    expect([...url.searchParams.keys()].filter((k) => !['camera', 'app', 'os', 'browser'].includes(k))).toEqual([]);
    fake.push(
      encodeRelayCapabilities({
        flags: CAP_PARITY_CHUNKS | CAP_STRIPED_DELIVERY | CAP_UPLINK_CARRIERS | CAP_KEYFRAME_CARRIERS | CAP_STRIPED_DVR,
        parityLevel: 0,
      }),
    );
    await tick();
    p.pushFrame(frame(1280, 720, 0) as unknown as VideoFrame);
    await tick();
    const chunk = (type: 'key' | 'delta', timestamp: number) => ({
      chunk: { type, timestamp, byteLength: 3, copyTo: (d: Uint8Array) => d.set([1, 2, 3]) },
      meta: type === 'key' ? { decoderConfig: { codec: 'avc1.42E01F' } } : undefined,
    });
    encoders[0].cb.onEncoded(chunk('key', 0));
    await tick();
    encoders[0].cb.onEncoded(chunk('delta', 33_000));
    encoders[0].cb.onEncoded(chunk('delta', 66_000));
    await tick();
    // One stream, for the keyframe, and it is a plain stream frame: not a
    // keyframe carrier's prologue, and no per-GOP carrier for the deltas.
    expect(fake.keyframeStreams).toHaveLength(1);
    expect(peekType(fake.keyframeStreams[0][0]).msgType).toBe(TYPE_STREAM_FRAME);
    const deltas = sentDatagrams.filter((s) => (s.tag as { kind: string }).kind === 'delta');
    expect(deltas).toHaveLength(2);
    expect(deltas.every((d) => d.datagrams.every((g) => peekType(g).msgType === TYPE_VIDEO_CHUNK))).toBe(true);
    p.close(true);
  });

  // docs/93 CM6: front ⇄ back is a new track in the same session. Both
  // cameras of a phone can deliver the same size, so the size alone cannot
  // be what rebuilds the encoder.
  it('trackChanged() rebuilds the encoder from the new track\'s first frame, even at the same size, in the same session', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p, gone, minted } = publisher();
    await p.start();
    fake.push(ANNOUNCE);
    fake.push(encodeResumeToken(TOKEN));
    p.pushFrame(frame(1280, 720, 5_000_000) as unknown as VideoFrame);
    await tick();
    p.pushFrame(frame(1280, 720, 5_040_000) as unknown as VideoFrame);
    expect(encoders).toHaveLength(1);
    expect(encoders[0].encoded).toHaveLength(2);

    p.trackChanged();
    expect(encoders[0].disposed).toBe(1);
    expect(encoders).toHaveLength(1); // nothing is configured before a frame of the new track exists
    // The new track's clock starts over: its first frame must not be held
    // back by the old track's frame-rate schedule.
    const first = frame(1280, 720, 0);
    p.pushFrame(first as unknown as VideoFrame);
    await tick();
    expect(encoders).toHaveLength(2);
    expect(encoders[1].config).toMatchObject({ width: 1280, height: 720 });
    expect(encoders[1].encoded).toEqual([first]);

    // And at another size, the size is the frame's.
    p.trackChanged();
    const upright = frame(480, 640, 0);
    p.pushFrame(upright as unknown as VideoFrame);
    await tick();
    expect(encoders).toHaveLength(3);
    expect(encoders[2].config).toMatchObject({ width: 480, height: 640 });
    expect(encoders[2].encoded).toEqual([upright]);

    // One session and one broadcast throughout.
    expect(connectWebTransport).toHaveBeenCalledTimes(1);
    expect(fake.close).not.toHaveBeenCalled();
    expect(gone).toEqual([]);
    expect(minted).toEqual([['K7XQ2M', 'a5'.repeat(16)]]);
    p.close(true);
  });

  it('trackChanged() while the encoder is still being configured discards that encoder', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p } = publisher();
    await p.start();
    const old = frame(1280, 720, 0);
    p.pushFrame(old as unknown as VideoFrame); // configure() is in flight
    p.trackChanged();
    await tick();
    expect(encoders[0].disposed).toBeGreaterThan(0);
    expect(encoders[0].encoded).toEqual([]);
    expect(old.close).toHaveBeenCalled();
    const first = frame(640, 480, 0);
    p.pushFrame(first as unknown as VideoFrame);
    await tick();
    expect(encoders).toHaveLength(2);
    expect(encoders[1].config).toMatchObject({ width: 640, height: 480 });
    expect(encoders[1].encoded).toEqual([first]);
    p.close(true);
  });

  it('close(true) closes the session with 4014 and releases the encoder and the sender', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p, gone } = publisher();
    await p.start();
    p.pushFrame(frame(1280, 720, 0) as unknown as VideoFrame);
    await tick();
    p.close(true);
    expect(fake.close).toHaveBeenCalledWith({ closeCode: CLOSE_CODE_BROADCASTER_STOPPED, reason: 'camera off' });
    expect(encoders[0].disposed).toBe(1);
    expect(senders[0].close).toHaveBeenCalled();
    await tick();
    expect(gone).toEqual([]); // the owner closed it: nothing to report
    // A frame after the close is closed, not encoded.
    const late = frame(1280, 720, 99_000);
    p.pushFrame(late as unknown as VideoFrame);
    expect(late.close).toHaveBeenCalled();
    expect(encoders[0].encoded).toHaveLength(1);
  });

  it('a refused dial rejects start() with a typed error and leaves nothing open', async () => {
    connectWebTransport.mockRejectedValue(new Error('WebTransport connection rejected'));
    const { p, gone } = publisher();
    await expect(p.start()).rejects.toBeInstanceOf(CameraPublishError);
    expect(senders).toHaveLength(0);
    expect(gone).toEqual([]);
  });

  it('close() racing the dial closes the session the dial delivers, with 4014', async () => {
    const fake = fakeWT();
    let resolveDial!: (wt: unknown) => void;
    connectWebTransport.mockReturnValue(new Promise((r) => (resolveDial = r)));
    const { p, minted } = publisher();
    const started = p.start();
    p.close(true);
    // The abort signal reached the dial.
    expect((connectWebTransport.mock.calls[0][2] as AbortSignal).aborted).toBe(true);
    resolveDial(fake.wt);
    await expect(started).resolves.toBeUndefined();
    expect(fake.close).toHaveBeenCalledWith({ closeCode: CLOSE_CODE_BROADCASTER_STOPPED, reason: 'camera off' });
    fake.push(ANNOUNCE);
    fake.push(encodeResumeToken(TOKEN));
    await tick();
    expect(minted).toEqual([]);
  });

  it('a dropped session is reported once, with the encoder released', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p, gone } = publisher();
    await p.start();
    p.pushFrame(frame(1280, 720, 0) as unknown as VideoFrame);
    await tick();
    fake.crash(new Error('Connection lost.'));
    await tick();
    expect(gone).toEqual([{ kind: 'closed', closeCode: null, cause: 'dropped', reason: 'Connection lost.' }]);
    expect(encoders[0].disposed).toBe(1);
    expect(senders[0].close).toHaveBeenCalled();
  });

  it('the in-band moderation notice makes the drop that follows a moderated ending', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p, gone } = publisher();
    await p.start();
    // Chrome never reads the close code: the notice is all it gets.
    fake.push(encodeSessionClosing(CLOSE_CODE_TERMINATED_BY_OPERATOR));
    await tick();
    fake.crash(new Error('Connection lost.'));
    await tick();
    expect(gone).toHaveLength(1);
    expect(gone[0]).toMatchObject({ kind: 'closed', closeCode: CLOSE_CODE_TERMINATED_BY_OPERATOR, cause: 'moderated' });
  });

  it('a close code the browser can read works without the notice', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p, gone } = publisher();
    await p.start();
    fake.die({ closeCode: CLOSE_CODE_TERMINATED_BY_OPERATOR });
    await tick();
    expect(gone[0]).toMatchObject({ kind: 'closed', closeCode: CLOSE_CODE_TERMINATED_BY_OPERATOR, cause: 'moderated' });
  });

  // docs/93 §5.2 steps 7 and 8: every camera the relay itself ends closes its
  // publisher with 4000. That is an ending, not a drop.
  it('4000 is a camera the relay ended, by the in-band notice or by a readable close code', async () => {
    const noticed = fakeWT();
    connectWebTransport.mockResolvedValue(noticed.wt);
    const a = publisher();
    await a.p.start();
    noticed.push(encodeSessionClosing(CLOSE_CODE_BROADCAST_ENDED));
    await tick();
    noticed.crash(new Error('Connection lost.'));
    await tick();
    expect(a.gone).toHaveLength(1);
    expect(a.gone[0]).toMatchObject({ kind: 'closed', closeCode: CLOSE_CODE_BROADCAST_ENDED, cause: 'ended' });

    const readable = fakeWT();
    connectWebTransport.mockResolvedValue(readable.wt);
    const b = publisher();
    await b.p.start();
    readable.die({ closeCode: CLOSE_CODE_BROADCAST_ENDED });
    await tick();
    expect(b.gone[0]).toMatchObject({ kind: 'closed', closeCode: CLOSE_CODE_BROADCAST_ENDED, cause: 'ended' });
  });

  it('any other close code is a drop', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p, gone } = publisher();
    await p.start();
    fake.die({ closeCode: CLOSE_CODE_SERVER_DRAINING });
    await tick();
    expect(gone[0]).toMatchObject({ kind: 'closed', closeCode: CLOSE_CODE_SERVER_DRAINING, cause: 'dropped' });
  });

  // docs/93 D31: Firefox's H.264 encoder holds 15–20 frames back whatever
  // latencyMode says (600 ms to 2 s on a 30 fps camera); its VP8 gives each
  // frame back at once. Measured, so it is detected, not sniffed.
  describe('an encoder that holds frames back', () => {
    const family = (c: string) => c.split('.')[0];
    async function running() {
      const fake = fakeWT();
      connectWebTransport.mockResolvedValue(fake.wt);
      const pub = publisher();
      await pub.p.start();
      pub.p.pushFrame(frame(1280, 720, 0) as unknown as VideoFrame);
      await tick();
      return { fake, ...pub };
    }

    it('is replaced by the next codec family, in the same session', async () => {
      const { p, fake, gone } = await running();
      expect(family(encoders[0].config.codecPreferences[0])).toBe('avc1');
      encoders[0].held = 7;
      p.pushFrame(frame(1280, 720, 33_334) as unknown as VideoFrame);
      expect(encoders[0].disposed).toBe(1);
      const next = frame(1280, 720, 66_667);
      p.pushFrame(next as unknown as VideoFrame);
      await tick();
      expect(encoders).toHaveLength(2);
      expect(encoders[1].config.codecPreferences).toEqual(DEFAULT_CODEC_PREFERENCES.filter((c) => family(c) !== 'avc1'));
      expect(encoders[1].encoded).toEqual([next]);
      expect(connectWebTransport).toHaveBeenCalledTimes(1);
      expect(fake.close).not.toHaveBeenCalled();
      expect(gone).toEqual([]);
      p.close(true);
    });

    it('is not offered to the next camera on the page', async () => {
      const first = await running();
      encoders[0].held = 7;
      first.p.pushFrame(frame(1280, 720, 33_334) as unknown as VideoFrame);
      first.p.close(true);
      const second = await running();
      expect(family(encoders[encoders.length - 1].config.codecPreferences[0])).toBe('vp09');
      second.p.close(true);
    });

    it('holding a few frames is normal: the encoder is kept', async () => {
      const { p } = await running();
      encoders[0].held = 6;
      p.pushFrame(frame(1280, 720, 33_334) as unknown as VideoFrame);
      expect(encoders[0].disposed).toBe(0);
      expect(encoders[0].encoded).toHaveLength(2);
      p.close(true);
    });

    // VP9 on the same Firefox held only ~4 frames and still took 229 ms a
    // frame: the latency itself is the rule, over ten frames.
    const output = (i: number, latencyMs: number) => ({
      chunk: { type: i === 0 ? 'key' : 'delta', timestamp: i * 33_333, byteLength: 3, copyTo: (d: Uint8Array) => d.set([1, 2, 3]) },
      meta: i === 0 ? { decoderConfig: { codec: 'avc1.4D4034' } } : undefined,
      encodeStartMs: 1_000 + i * 33,
      encodeEndMs: 1_000 + i * 33 + latencyMs,
    });

    it('that is slow to give frames back is replaced too, from ten frames of evidence', async () => {
      const { p } = await running();
      for (let i = 0; i < 9; i++) encoders[0].cb.onEncoded(output(i, 200));
      p.pushFrame(frame(1280, 720, 33_334) as unknown as VideoFrame);
      expect(encoders[0].disposed).toBe(0);
      encoders[0].cb.onEncoded(output(9, 200));
      p.pushFrame(frame(1280, 720, 66_667) as unknown as VideoFrame);
      expect(encoders[0].disposed).toBe(1);
      p.pushFrame(frame(1280, 720, 100_000) as unknown as VideoFrame);
      await tick();
      expect(family(encoders[1].config.codecPreferences[0])).toBe('vp09');
      p.close(true);
    });

    it('an encoder that gives frames back in time is kept', async () => {
      const { p } = await running();
      for (let i = 0; i < 30; i++) encoders[0].cb.onEncoded(output(i, i % 10 === 0 ? 400 : 40));
      p.pushFrame(frame(1280, 720, 33_334) as unknown as VideoFrame);
      expect(encoders[0].disposed).toBe(0);
      p.close(true);
    });

    it('when every family holds frames back, the last one is kept', async () => {
      const { p, gone } = await running();
      let ts = 33_334;
      const step = async () => {
        encoders[encoders.length - 1].held = 7;
        p.pushFrame(frame(1280, 720, ts) as unknown as VideoFrame);
        ts += 33_334;
        p.pushFrame(frame(1280, 720, ts) as unknown as VideoFrame);
        ts += 33_334;
        await tick();
      };
      await step(); // avc1 → vp09
      await step(); // vp09 → vp8
      expect(family(encoders[encoders.length - 1].config.codecPreferences[0])).toBe('vp8');
      const last = encoders.length;
      await step(); // vp8 is all there is
      expect(encoders).toHaveLength(last);
      expect(encoders[last - 1].disposed).toBe(0);
      expect(gone).toEqual([]);
      p.close(true);
    });
  });

  it('no codec for the camera ends the session with 4014 and says so', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    configureFail = new Error('No codec / config combination supported at 1280x720@30.');
    const { p, gone } = publisher();
    await p.start();
    const first = frame(1280, 720, 0);
    p.pushFrame(first as unknown as VideoFrame);
    await tick();
    expect(gone).toEqual([{ kind: 'encoder', message: 'No codec / config combination supported at 1280x720@30.' }]);
    expect(first.close).toHaveBeenCalled();
    expect(encoders[0].disposed).toBeGreaterThan(0);
    expect(fake.close).toHaveBeenCalledWith({ closeCode: CLOSE_CODE_BROADCASTER_STOPPED, reason: 'camera off' });
  });

  it('an encoder error while running does the same', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p, gone } = publisher();
    await p.start();
    p.pushFrame(frame(1280, 720, 0) as unknown as VideoFrame);
    await tick();
    encoders[0].cb.onError(new Error('encoder died'));
    expect(gone).toEqual([{ kind: 'encoder', message: 'encoder died' }]);
    expect(fake.close).toHaveBeenCalled();
  });
});

// R93 (docs/97 D6, §5.4): what the camera hands its owner for telemetry.
describe('CameraPublisher telemetry', () => {
  const HELLO = {
    enabled: true,
    reportIntervalMs: 2000,
    token: '00012345000102030405060708090a0ba1a2a3a4a5a6a7a8',
    broadcastKey: '1a2b3c4d5e6f',
  };

  function reporting(now: () => number = () => performance.now()) {
    const hellos: unknown[] = [];
    const urls: string[] = [];
    const stats: CameraStats[] = [];
    const swaps: [string, string][] = [];
    const cb: CameraPublisherCallbacks = {
      onMinted: () => {},
      onGone: () => {},
      onTelemetryHello: (h) => hellos.push(h),
      onTelemetryEndpoint: (u) => urls.push(u),
      onStats: (s) => stats.push(s),
      onCodecSwap: (from, to) => swaps.push([from, to]),
    };
    const p = new CameraPublisher(
      { serverUrl: 'https://relay.test:4433', connectOpts: { certHashHex: 'ab' }, ticketHex: 'abcd01', now },
      cb,
    );
    return { p, hellos, urls, stats, swaps };
  }

  const output = (i: number, latencyMs: number) => ({
    chunk: { type: i === 0 ? 'key' : 'delta', timestamp: i * 33_333, byteLength: 3, copyTo: (d: Uint8Array) => d.set([1, 2, 3]) },
    meta: i === 0 ? { decoderConfig: { codec: 'avc1.4D4034' } } : undefined,
    encodeStartMs: 1_000 + i * 33,
    encodeEndMs: 1_000 + i * 33 + latencyMs,
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('hands over the telemetry hello and the advertised endpoint', async () => {
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p, hellos, urls } = reporting();
    await p.start();
    fake.push(encodeTelemetryHello(HELLO));
    fake.push(encodeTelemetryEndpoint('https://telemetry.example/v1/ingest'));
    await tick();
    await tick();
    expect(hellos).toEqual([HELLO]);
    expect(urls).toEqual(['https://telemetry.example/v1/ingest']);
    p.close(true);
  });

  it('reports CameraStats once a second: codec, median latency, rates, size and counters', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let clock = 0;
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p, stats } = reporting(() => clock);
    await p.start();
    p.pushFrame(frame(1280, 720, 0) as unknown as VideoFrame);
    await tick();
    for (let i = 0; i < 30; i++) encoders[0].cb.onEncoded(output(i, i < 20 ? 40 : 12));
    encoders[0].held = 2;
    clock = 1_000;
    vi.advanceTimersByTime(1_000);
    expect(stats).toHaveLength(1);
    expect(stats[0]).toEqual({
      codec: encoders[0].config.codecPreferences[0],
      encodeLatencyMs: 12, // the last ten frames, not the thirty
      held: 2,
      encodedFps: 30,
      sentFps: 30,
      width: 1280,
      height: 720,
      keyframes: 1,
      swaps: 0,
    });
    // The next second counts only its own frames.
    for (let i = 30; i < 45; i++) encoders[0].cb.onEncoded(output(i, 12));
    clock = 2_000;
    vi.advanceTimersByTime(1_000);
    expect(stats[1]).toMatchObject({ encodedFps: 15, sentFps: 15, keyframes: 1 });
    p.close(true);
    vi.advanceTimersByTime(5_000);
    expect(stats).toHaveLength(2); // nothing after close
  });

  it('leaves out the codec and the latency before there is an encoder', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let clock = 0;
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p, stats } = reporting(() => clock);
    await p.start();
    clock = 1_000;
    vi.advanceTimersByTime(1_000);
    expect(stats[0]).toEqual({ held: 0, encodedFps: 0, sentFps: 0, width: 0, height: 0, keyframes: 0, swaps: 0 });
    p.close(true);
  });

  it('names a codec swap by families when the replacement is configured, and counts it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const fake = fakeWT();
    connectWebTransport.mockResolvedValue(fake.wt);
    const { p, swaps, stats } = reporting(() => 0);
    await p.start();
    p.pushFrame(frame(1280, 720, 0) as unknown as VideoFrame);
    await tick();
    encoders[0].held = 7;
    p.pushFrame(frame(1280, 720, 33_334) as unknown as VideoFrame);
    expect(swaps).toEqual([]); // the replacement is not known yet
    p.pushFrame(frame(1280, 720, 66_667) as unknown as VideoFrame);
    await tick();
    expect(swaps).toEqual([['avc1', 'vp09']]);
    vi.advanceTimersByTime(1_000);
    expect(stats[0]).toMatchObject({ swaps: 1, codec: encoders[1].config.codecPreferences[0] });
    // A new size is not a swap.
    p.pushFrame(frame(640, 480, 100_000) as unknown as VideoFrame);
    await tick();
    expect(swaps).toHaveLength(1);
    p.close(true);
  });
});
