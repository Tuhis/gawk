// ViewerPipeline close handling. connection + decoder are mocked; the fake
// WebTransport models only what the pipeline touches (closed promise,
// close()). The datagram read loop is driven by the mocked readDatagrams.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const connectWebTransport = vi.fn();
const readDatagrams = vi.fn();
// Shared across every mocked Decoder instance so a test can assert exactly
// which frames actually reached the decoder (the observable freeze-on-gap
// behavior: gapped deltas are never handed to decode()).
const decodeSpy = vi.fn();
const configureSpy = vi.fn();

const readServerStreams = vi.fn();

vi.mock('./connection', async () => {
  const actual = await vi.importActual<typeof import('./connection')>('./connection');
  return {
    connectWebTransport: (...args: unknown[]) => connectWebTransport(...args),
    readDatagrams: (...args: unknown[]) => readDatagrams(...args),
    readServerStreams: (...args: unknown[]) => readServerStreams(...args),
    newCarrierCounters: () => ({ streamsOpened: 0, recordsReceived: 0, streamsAborted: 0, malformed: 0 }),
    openDatagramWriter: actual.openDatagramWriter,
  };
});

// The latest Decoder instance's callbacks, so a test can fire onDecoded (the
// pipeline's measurement point for live-edge drift + absolute latency).
const decoderCbs: { value: { onDecoded: (d: unknown) => void } | null } = { value: null };

vi.mock('../media/decoder', () => ({
  Decoder: class {
    queueSize = 0;
    configure = (...args: unknown[]) => configureSpy(...args);
    decode = (...args: unknown[]) => decodeSpy(...args);
    close = vi.fn(() => Promise.resolve());
    constructor(cbs: { onDecoded: (d: unknown) => void }) {
      decoderCbs.value = cbs;
    }
  },
}));

import { timeOriginMs } from './time-sync';
import { INCOMING_DATAGRAM_BUFFER } from './datagram-buffer';
import { getAvSkewMs, notePlayhead, resetAvSync } from './av-sync';
import {
  MAX_PLAUSIBLE_LATENCY_MS,
  SESSION_STALL_MS,
  ViewerPipeline,
  type ViewerCallbacks,
  type ViewerStats,
} from './viewer';
import type { RenderSink } from './render-sink';
import { getDvrGranted, setDvrGranted, setViewerDeliveryMode } from './playout';
import type { ViewerTransport, ViewerTransportCallbacks } from './viewer-transport';
import {
  CLOSE_CODE_BROADCAST_ENDED,
  CLOSE_CODE_TERMINATED_BY_OPERATOR,
  encodeAudioConfig,
  encodeAudioFrame,
  encodeClockMapping,
  encodeDecoderConfig,
  encodeVideoChunk,
  encodeViewerCount,
  encodeDeliveryAck,
  encodeVideoUndeliverable,
} from './wire';
import { DEFAULT_DVR_BUFFER_MS, MAX_DVR_BUFFER_MS } from '../config';

function makeFakeWT(closedAfterMs: number, closeInfo: unknown) {
  const closed = new Promise((res) => {
    setTimeout(() => res(closeInfo), closedAfterMs);
  });
  return {
    closed,
    close: vi.fn(),
  } as unknown as WebTransport;
}

interface Recorded {
  cbs: ViewerCallbacks;
  errors: { message: string; closeCode?: number }[];
  events: string[];
}

function makeCallbacks(): Recorded {
  const errors: Recorded['errors'] = [];
  const events: string[] = [];
  const cbs: ViewerCallbacks = {
    onDecodedFrame: () => {},
    onConfig: () => {},
    onStats: () => {},
    onError: (e) => {
      errors.push({ message: e.message, closeCode: (e as { closeCode?: number }).closeCode });
      events.push('error');
    },
    onEnded: () => events.push('ended'),
  };
  return { cbs, errors, events };
}

beforeEach(() => {
  vi.stubGlobal('window', globalThis);
  // WebCodecs is absent under node; the viewer wraps each frame in one.
  vi.stubGlobal(
    'EncodedVideoChunk',
    class {
      init: unknown;
      constructor(init: unknown) {
        this.init = init;
      }
    },
  );
  connectWebTransport.mockReset();
  readDatagrams.mockReset();
  readServerStreams.mockReset();
  // No keyframe streams arrive in these tests (keyframes are driven via
  // datagrams); the loop just stays open for the life of the session.
  readServerStreams.mockReturnValue(new Promise(() => {}));
  decodeSpy.mockReset();
  configureSpy.mockReset();
});

// Single-chunk datagrams (chunkCount 1 => the reassembler emits on arrival).
// The decoder is mocked, so payload bytes are irrelevant.
function configDgram(): Uint8Array {
  return encodeDecoderConfig({ codec: 'vp8', extradata: new Uint8Array(0) });
}
function frameDgram(frameId: number, keyframe: boolean): Uint8Array {
  return encodeVideoChunk(
    { keyframe, frameId, chunkIndex: 0, chunkCount: 1, timestampUs: BigInt(frameId * 1000) },
    new Uint8Array([1, 2, 3]),
  );
}
// One Opus packet. The audio lane is the media-stall watchdog's continuous
// reference medium (video capture is damage-driven; audio is not).
function audioDgram(seq: number): Uint8Array {
  return encodeAudioFrame({ seq, timestampUs: BigInt(seq * 20_000) }, new Uint8Array([1, 2, 3]));
}
// Lets the decoder op-chain (promise microtasks) settle after delivering.
async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// Every primary dial carries a freshly minted ?owner= token and the R59
// client identity. These URL tests assert everything EXCEPT those two (the
// token is random per attempt, the identity comes from the user agent and has
// its own tests): both are validated, stripped, and the rest compared exactly.
function expectDialed(expectedWithoutOwner: string, opts: unknown): void {
  const call = connectWebTransport.mock.calls.at(-1) as [string, unknown];
  const u = new URL(call[0]);
  expect(u.searchParams.get('owner')).toMatch(/^[0-9a-f]{16}$/);
  u.searchParams.delete('owner');
  expect(u.searchParams.get('app')).toBe('web');
  for (const k of ['app', 'os', 'browser']) u.searchParams.delete(k);
  expect(u.toString()).toBe(expectedWithoutOwner);
  expect(call[1]).toBe(opts);
}

describe('ViewerPipeline', () => {
  it('dials /subscribe/<id>', async () => {
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    readDatagrams.mockReturnValue(new Promise(() => {})); // session stays up
    const { cbs } = makeCallbacks();
    const opts = {};
    const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', opts, cbs);
    await pipeline.start();
    expectDialed('https://relay.test:4433/subscribe/K7XQ2M', opts);
    await pipeline.stop();
  });

  it('marks a rejoin with ?rejoin=1 and a first dial with nothing (R59)', async () => {
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    readDatagrams.mockReturnValue(new Promise(() => {}));
    const { cbs } = makeCallbacks();
    const opts = { rejoin: true };
    const p = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', opts, cbs);
    await p.start();
    expectDialed('https://relay.test:4433/subscribe/K7XQ2M?rejoin=1', opts);
    await p.stop();
  });

  // R74 (docs/76 item 43.7): a client that will follow a PoP offer says so
  // on every CONNECT to home, so home can hold its demand briefly.
  it('says ?lr=1 when it will follow a local relay offer', async () => {
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    readDatagrams.mockReturnValue(new Promise(() => {}));
    const { cbs } = makeCallbacks();
    const opts = { followOffers: true };
    const p = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', opts, cbs);
    await p.start();
    expectDialed('https://relay.test:4433/subscribe/K7XQ2M?lr=1', opts);
    await p.stop();
  });

  it('mints a fresh ?owner= token per attempt (docs/35 §14)', async () => {
    // Legs are per-attempt, and a reconnect's fresh session set must not
    // share the dead set's identity — a reused token would let the old
    // primary's death reap the new attempt's legs.
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    readDatagrams.mockReturnValue(new Promise(() => {}));
    const { cbs } = makeCallbacks();
    const tokens: (string | null)[] = [];
    for (let i = 0; i < 2; i++) {
      connectWebTransport.mockClear();
      const p = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, cbs);
      await p.start();
      const [calledUrl] = connectWebTransport.mock.calls[0] as [string, unknown];
      tokens.push(new URL(calledUrl).searchParams.get('owner'));
      await p.stop();
    }
    expect(tokens[0]).toMatch(/^[0-9a-f]{16}$/);
    expect(tokens[1]).toMatch(/^[0-9a-f]{16}$/);
    expect(tokens[0]).not.toBe(tokens[1]);
  });

  it('appends ?parity= only when the viewer opted DOWN from the fleet default (R29)', async () => {
    // The fleet decides the level and the viewer can only opt down, so the
    // DEFAULT must send no parameter at all — that is what lets the relay's
    // default apply.
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    readDatagrams.mockReturnValue(new Promise(() => {}));
    const { cbs } = makeCallbacks();
    const defaultOpts = {};
    const p1 = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', defaultOpts, cbs);
    await p1.start();
    expectDialed('https://relay.test:4433/subscribe/K7XQ2M', defaultOpts);
    await p1.stop();

    for (const level of [0, 1] as const) {
      connectWebTransport.mockClear();
      const opts = { parityLevel: level };
      const p2 = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', opts, cbs);
      await p2.start();
      expectDialed(`https://relay.test:4433/subscribe/K7XQ2M?parity=${level}`, opts);
      await p2.stop();
    }
  });

  it('appends ?delivery=reliable when resilient delivery is requested (R19)', async () => {
    // The toggle reaches the relay as a subscribe-time query param, nothing
    // else changes.
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    readDatagrams.mockReturnValue(new Promise(() => {}));
    const { cbs } = makeCallbacks();
    const opts = { deliveryMode: 'reliable' as const };
    const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', opts, cbs);
    await pipeline.start();
    // Plain Resilient mode asks for carriers and NOT for a ring. Sending
    // buffer= here would have the relay serve this viewer from a cursor with a
    // 3 s staleness bound while it holds ~0.5 s — the two ends disagreeing
    // about how far behind it is.
    expectDialed('https://relay.test:4433/subscribe/K7XQ2M?delivery=reliable', opts);
    await pipeline.stop();
  });

  it('asks for a ring only on the deep-buffer step (R21)', async () => {
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    readDatagrams.mockReturnValue(new Promise(() => {}));
    setViewerDeliveryMode('deep');
    try {
      const { cbs } = makeCallbacks();
      const opts = { deliveryMode: 'reliable' as const };
      const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', opts, cbs);
      await pipeline.start();
      expectDialed(
        `https://relay.test:4433/subscribe/K7XQ2M?delivery=reliable&buffer=${DEFAULT_DVR_BUFFER_MS}`,
        opts,
      );
      await pipeline.stop();
    } finally {
      setViewerDeliveryMode('live');
    }
  });

  // The worker case: no `window`, and the config arrives (on globalThis,
  // which is `self` in a worker) after every module was imported. The
  // deployment's buffer must still reach the relay, not the 3 s default.
  it("asks the relay for the deployment's dvrBufferMs in a worker context", async () => {
    vi.stubGlobal('window', undefined);
    const scope = globalThis as { __GAWK_CONFIG__?: unknown };
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    readDatagrams.mockReturnValue(new Promise(() => {}));
    scope.__GAWK_CONFIG__ = { dvrBufferMs: 4000 };
    setViewerDeliveryMode('deep');
    try {
      const { cbs } = makeCallbacks();
      const opts = { deliveryMode: 'reliable' as const };
      const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', opts, cbs);
      await pipeline.start();
      expectDialed('https://relay.test:4433/subscribe/K7XQ2M?delivery=reliable&buffer=4000', opts);
      await pipeline.stop();
    } finally {
      setViewerDeliveryMode('live');
      delete scope.__GAWK_CONFIG__;
    }
  });

  it('reconnects when keyframes stop while deltas keep arriving (Safari stream-path stall)', async () => {
    // The viewer's stream path can wedge (seen on Safari) while datagrams keep
    // flowing (QUIC datagrams are not flow-controlled; streams are). Keyframes
    // stop, the reorder buffer parks in waiting-for-keyframe and ages out every
    // delta, and playback freezes permanently — with no close code and no
    // error, so nothing reconnects. A viewer taking frames but starved of
    // keyframes must give up and let ViewerSession reconnect into a fresh
    // session.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      let deliver!: (d: Uint8Array) => void;
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async (cb) => {
          deliver = cb.onDatagram;
        },
        sampleConnectionStats: () => null,
        sampleTimeSync: () => null,
        close: () => {},
      };
      const { cbs, errors } = makeCallbacks();
      const pipeline = new ViewerPipeline(
        'https://relay.test:4433',
        'K7XQ2M',
        {},
        cbs,
        null,
        () => fakeTransport,
      );
      await pipeline.start();

      // A healthy start: config + a keyframe, so the watchdog has a baseline.
      deliver(configDgram());
      deliver(frameDgram(1, true));
      await vi.advanceTimersByTimeAsync(0);

      // Deltas keep arriving, but no keyframe ever lands again.
      for (let i = 0; i < 240; i++) {
        deliver(frameDgram(i + 2, false));
        await vi.advanceTimersByTimeAsync(50);
      }

      expect(errors.length).toBeGreaterThan(0);
      // Reconnectable, not fatal: no close code means ViewerSession retries.
      expect((errors[0] as Error & { closeCode?: number }).closeCode).toBeUndefined();

      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not reconnect when a static screen moves again before its next keyframe', async () => {
    // Capture is damage-driven: a static screen sends nothing, and the native
    // encoders count their GOP in frames, so the first frames after it are
    // deltas while the last keyframe is as old as the pause. The same goes for
    // a slow trickle (a blinking cursor), whose GOP lasts many seconds.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      let deliver!: (d: Uint8Array) => void;
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async (cb) => {
          deliver = cb.onDatagram;
        },
        sampleConnectionStats: () => null,
        sampleTimeSync: () => null,
        close: () => {},
      };
      const { cbs, errors } = makeCallbacks();
      const pipeline = new ViewerPipeline(
        'https://relay.test:4433',
        'K7XQ2M',
        {},
        cbs,
        null,
        () => fakeTransport,
      );
      await pipeline.start();

      // A healthy start: config + a keyframe, so the watchdog has a baseline.
      deliver(configDgram());
      deliver(frameDgram(1, true));
      await vi.advanceTimersByTimeAsync(0);

      let id = 2;
      // The screen stands still, with the relay's keepalive proving the session.
      for (let i = 0; i < 6; i++) {
        deliver(encodeViewerCount(1));
        await vi.advanceTimersByTimeAsync(5000);
      }
      // It moves again: most of a GOP of deltas, no keyframe yet.
      for (let i = 0; i < 25; i++) {
        deliver(frameDgram(id++, false));
        await vi.advanceTimersByTimeAsync(16);
      }
      expect(errors).toEqual([]);

      // Then two changes a second: a 30-frame GOP lasts 15 s.
      deliver(frameDgram(id++, true));
      for (let i = 0; i < 29; i++) {
        deliver(frameDgram(id++, false));
        await vi.advanceTimersByTimeAsync(500);
      }
      expect(errors).toEqual([]);

      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not reconnect when the broadcaster is away but the session is alive', async () => {
    // A broadcaster who stepped away sends no media at all, and the viewer
    // must stay connected (the keepalive holds the session open on purpose),
    // not reconnect-loop against an idle broadcast. What proves the session
    // is still alive is the relay's ViewerCount keepalive, which
    // keeps arriving every ViewerCountKeepalive (5 s) with the publisher away.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      let deliver!: (d: Uint8Array) => void;
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async (cb) => {
          deliver = cb.onDatagram;
        },
        sampleConnectionStats: () => null,
        sampleTimeSync: () => null,
        close: () => {},
      };
      const { cbs, errors } = makeCallbacks();
      const pipeline = new ViewerPipeline(
        'https://relay.test:4433',
        'K7XQ2M',
        {},
        cbs,
        null,
        () => fakeTransport,
      );
      await pipeline.start();

      deliver(configDgram());
      deliver(frameDgram(1, true));
      await vi.advanceTimersByTimeAsync(0);

      // No media for 30 s, but the relay's count keepalive keeps landing.
      for (let i = 0; i < 6; i++) {
        deliver(encodeViewerCount(1));
        await vi.advanceTimersByTimeAsync(5_000);
      }

      expect(errors).toEqual([]);
      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reconnects when all media stops while the broadcaster keeps publishing (stream wedge)', async () => {
    // In Deep buffer every medium rides the stream path — video carriers,
    // keyframe streams and audio's own carrier — so a WebKit stream wedge
    // stops all of it dead. That disqualifies checkKeyframeStall, which
    // requires frames to still be arriving, while the relay's control sideband
    // keeps landing on datagrams and holds checkSessionStall off.
    //
    // The discriminators are the broadcaster's ClockMapping (published every 5 s
    // *only while capturing*, on datagrams) and audio having stopped too — see
    // the static-screen guard below for why audio is not optional here.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      let deliver!: (d: Uint8Array) => void;
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async (cb) => {
          deliver = cb.onDatagram;
        },
        sampleConnectionStats: () => null,
        sampleTimeSync: () => null,
        close: () => {},
      };
      const { cbs, errors } = makeCallbacks();
      const pipeline = new ViewerPipeline(
        'https://relay.test:4433',
        'K7XQ2M',
        {},
        cbs,
        null,
        () => fakeTransport,
      );
      await pipeline.start();

      deliver(configDgram());
      deliver(frameDgram(1, true));
      deliver(audioDgram(1));
      await vi.advanceTimersByTimeAsync(0);

      // Both media are gone; the sideband keeps arriving — the keepalive every
      // 5 s and the broadcaster's mapping on its own 5 s cadence.
      for (let i = 0; i < 4; i++) {
        await vi.advanceTimersByTimeAsync(5_000);
        deliver(encodeViewerCount(1));
        deliver(encodeClockMapping(1_000n));
      }

      expect(errors.length).toBeGreaterThan(0);
      // Reconnectable, not fatal: no close code means ViewerSession retries.
      expect((errors[0] as Error & { closeCode?: number }).closeCode).toBeUndefined();
      // Specifically the media watchdog: the sideband never goes quiet for more
      // than 5 s here, so the dead-session one cannot be what fired.
      expect(errors[0].message).toContain('still publishing');

      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not fire the media watchdog on a static screen (damage-driven capture)', async () => {
    // The case that makes "no video while mappings arrive" unsound on its own:
    // screen capture is damage-driven and stops entirely on a static screen, so
    // a paused game produces no frames for minutes while the broadcaster is
    // perfectly healthy and its 5 s mappings keep coming. Audio is what
    // separates the two — it is not damage-driven, so it keeps flowing here and
    // must veto the watchdog.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      let deliver!: (d: Uint8Array) => void;
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async (cb) => {
          deliver = cb.onDatagram;
        },
        sampleConnectionStats: () => null,
        sampleTimeSync: () => null,
        close: () => {},
      };
      const { cbs, errors } = makeCallbacks();
      const pipeline = new ViewerPipeline(
        'https://relay.test:4433',
        'K7XQ2M',
        {},
        cbs,
        null,
        () => fakeTransport,
      );
      await pipeline.start();

      deliver(configDgram());
      deliver(frameDgram(1, true));
      await vi.advanceTimersByTimeAsync(0);

      // 30 s of static screen: no frames at all, audio and mappings unaffected.
      for (let i = 0; i < 30; i++) {
        deliver(audioDgram(i + 1));
        await vi.advanceTimersByTimeAsync(1_000);
        if (i % 5 === 0) deliver(encodeClockMapping(1_000n));
      }

      expect(errors).toEqual([]);
      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not fire the media watchdog when the broadcaster stops publishing', async () => {
    // The away transition, which must NOT reconnect: the broadcaster's last
    // mapping can land right after its last media, so one mapping after the
    // silence starts proves nothing. Requiring two is what makes the watchdog
    // structurally safe here — a publisher that stopped sends no more.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      let deliver!: (d: Uint8Array) => void;
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async (cb) => {
          deliver = cb.onDatagram;
        },
        sampleConnectionStats: () => null,
        sampleTimeSync: () => null,
        close: () => {},
      };
      const { cbs, errors } = makeCallbacks();
      const pipeline = new ViewerPipeline(
        'https://relay.test:4433',
        'K7XQ2M',
        {},
        cbs,
        null,
        () => fakeTransport,
      );
      await pipeline.start();

      deliver(configDgram());
      deliver(frameDgram(1, true));
      deliver(audioDgram(1));
      await vi.advanceTimersByTimeAsync(0);
      // One trailing mapping, then the publisher is gone — only the relay's
      // keepalive remains, for well past the media threshold.
      deliver(encodeClockMapping(1_000n));
      for (let i = 0; i < 2; i++) {
        await vi.advanceTimersByTimeAsync(5_000);
        deliver(encodeViewerCount(1));
      }

      expect(errors).toEqual([]);
      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  describe('relay undeliverable-video notice (docs/24 finding 19)', () => {
    // The relay says "I hold video for you and cannot deliver it" on a
    // datagram once its keyframe hand-offs to this viewer have moved no bytes
    // for 3 s, and repeats it at most once a second while that holds. A static
    // screen produces no keyframes, so it never produces the notice — which is
    // what lets the viewer act on it where its own heuristics cannot: a
    // broadcast with no audio has nothing continuous to compare against.
    async function startPipeline(): Promise<{
      deliver: (d: Uint8Array) => void;
      errors: Recorded['errors'];
      pipeline: ViewerPipeline;
    }> {
      let deliver!: (d: Uint8Array) => void;
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async (cb) => {
          deliver = cb.onDatagram;
        },
        sampleConnectionStats: () => null,
        sampleTimeSync: () => null,
        close: () => {},
      };
      const { cbs, errors } = makeCallbacks();
      const pipeline = new ViewerPipeline(
        'https://relay.test:4433',
        'K7XQ2M',
        { deliveryMode: 'reliable' },
        cbs,
        null,
        () => fakeTransport,
      );
      await pipeline.start();
      return { deliver, errors, pipeline };
    }

    beforeEach(() => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
      });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('reconnects on a confirmed notice, with no audio at all', async () => {
      const { deliver, errors, pipeline } = await startPipeline();
      deliver(configDgram());
      deliver(frameDgram(1, true));
      await vi.advanceTimersByTimeAsync(0);

      // Video stops; the relay's notices keep landing on datagrams. No audio
      // ever arrived, so the media watchdog is disarmed by design.
      deliver(encodeVideoUndeliverable({ keyframeId: 11, stalledMs: 3000 }));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(errors).toEqual([]); // one notice is not yet a verdict
      deliver(encodeVideoUndeliverable({ keyframeId: 21, stalledMs: 4000 }));
      await vi.advanceTimersByTimeAsync(0);

      expect(errors.length).toBe(1);
      // Reconnectable, not fatal: no close code means ViewerSession retries.
      expect(errors[0].closeCode).toBeUndefined();
      expect(errors[0].message).toContain('cannot deliver');
      await pipeline.stop();
    });

    it('ignores notices naming a keyframe it already holds (stale, queued behind an outage)', async () => {
      const { deliver, errors, pipeline } = await startPipeline();
      deliver(configDgram());
      deliver(frameDgram(30, true));
      await vi.advanceTimersByTimeAsync(0);

      // A real relay's stalledMs grows between notices; keeping it ahead of the
      // keyframe's age keeps every pass on the stale path (docs/24 D7).
      for (let i = 0; i < 4; i++) {
        const stalledMs = 3000 + 1000 * i;
        deliver(encodeVideoUndeliverable({ keyframeId: 21, stalledMs }));
        deliver(encodeVideoUndeliverable({ keyframeId: 30, stalledMs }));
        await vi.advanceTimersByTimeAsync(1_000);
      }
      expect(errors).toEqual([]);
      await pipeline.stop();
    });

    it('stands down when the named keyframe arrives after the first notice', async () => {
      const { deliver, errors, pipeline } = await startPipeline();
      deliver(configDgram());
      deliver(frameDgram(1, true));
      await vi.advanceTimersByTimeAsync(0);

      // A burst of notices that queued behind a cleared outage, then the
      // keyframe they named. The relay has recovered and sends no more.
      deliver(encodeVideoUndeliverable({ keyframeId: 11, stalledMs: 3000 }));
      deliver(encodeVideoUndeliverable({ keyframeId: 11, stalledMs: 3200 }));
      await vi.advanceTimersByTimeAsync(100);
      deliver(frameDgram(11, true));
      await vi.advanceTimersByTimeAsync(2_000);
      // A later, unrelated episode starts its own confirmation from scratch.
      deliver(encodeVideoUndeliverable({ keyframeId: 41, stalledMs: 3000 }));
      await vi.advanceTimersByTimeAsync(0);

      expect(errors).toEqual([]);
      await pipeline.stop();
    });

    it('still acts after a broadcaster restart reset the frameIds', async () => {
      // A new publisher session numbers frames from 0 again, and the relay's
      // notices follow it. Holding keyframe 100000 from the old timeline must
      // not make every new-timeline notice look stale.
      const { deliver, errors, pipeline } = await startPipeline();
      deliver(configDgram());
      deliver(frameDgram(100_000, true));
      deliver(frameDgram(3, true)); // the restarted broadcaster's first keyframe
      await vi.advanceTimersByTimeAsync(0);

      deliver(encodeVideoUndeliverable({ keyframeId: 13, stalledMs: 3000 }));
      await vi.advanceTimersByTimeAsync(1_000);
      deliver(encodeVideoUndeliverable({ keyframeId: 23, stalledMs: 4000 }));
      await vi.advanceTimersByTimeAsync(0);

      expect(errors.length).toBe(1);
      expect(errors[0].message).toContain('cannot deliver');
      await pipeline.stop();
    });

    it('still acts when it is wedged across a broadcaster restart (no new-run keyframe ever arrives)', async () => {
      // The relay keeps this session across a new publisher session, so its
      // notices name the new run's keyframes (60, 120, …) while all this
      // viewer holds is the old run's 100000, which compares as "later".
      // Its last keyframe is older than the stall the relay reports, so it
      // cannot be the reason the notice is stale.
      const { deliver, errors, pipeline } = await startPipeline();
      deliver(configDgram());
      deliver(frameDgram(100_000, true));
      await vi.advanceTimersByTimeAsync(500); // the wedge starts; the broadcaster restarts

      await vi.advanceTimersByTimeAsync(3_000);
      deliver(encodeVideoUndeliverable({ keyframeId: 60, stalledMs: 3000 }));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(errors).toEqual([]);
      deliver(encodeVideoUndeliverable({ keyframeId: 120, stalledMs: 4000 }));
      await vi.advanceTimersByTimeAsync(0);

      expect(errors.length).toBe(1);
      expect(errors[0].closeCode).toBeUndefined();
      expect(errors[0].message).toContain('cannot deliver');
      await pipeline.stop();
    });

    it('does not let an arm from an earlier stall confirm a later notice on its own', async () => {
      // An episode arms, then the broadcaster restarts and the viewer recovers
      // on the new run's keyframes, which never "reach" the armed old-run ID.
      // A much later stall's first notice is a new episode, not the second
      // notice of the old one.
      const { deliver, errors, pipeline } = await startPipeline();
      deliver(configDgram());
      deliver(frameDgram(100_000, true));
      await vi.advanceTimersByTimeAsync(3_500);
      deliver(encodeVideoUndeliverable({ keyframeId: 100_060, stalledMs: 3000 }));
      await vi.advanceTimersByTimeAsync(200);
      deliver(frameDgram(3, true)); // recovered, on the restarted broadcaster
      await vi.advanceTimersByTimeAsync(10_000); // a static screen: nothing arrives

      deliver(encodeVideoUndeliverable({ keyframeId: 63, stalledMs: 3000 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(errors).toEqual([]);
      // Its own second notice still confirms it.
      await vi.advanceTimersByTimeAsync(1_000);
      deliver(encodeVideoUndeliverable({ keyframeId: 63, stalledMs: 4000 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(errors.length).toBe(1);
      await pipeline.stop();
    });

    it('never hands the notice to the reassembler as a bad datagram', async () => {
      const { deliver, pipeline } = await startPipeline();
      deliver(configDgram());
      deliver(frameDgram(1, true));
      deliver(encodeVideoUndeliverable({ keyframeId: 1, stalledMs: 3000 }));
      deliver(new Uint8Array([0x01, 0x1e, 0x00])); // malformed: dropped, not fatal
      await vi.advanceTimersByTimeAsync(600);
      const stats = (pipeline as unknown as { reassembler: { getStats(): { badDatagrams: number } } })
        .reassembler.getStats();
      expect(stats.badDatagrams).toBe(0);
      await pipeline.stop();
    });
  });

  it('reconnects when the session goes completely silent (dead session, no signal)', async () => {
    // WebKit can leave a session the relay already dropped without any signal —
    // wt.closed never resolves and no read loop rejects — so the viewer sits on
    // a corpse showing stale stats, with no error and no reconnect. The
    // keyframe watchdog cannot help: it only fires while frames are still
    // arriving, and nothing is. Total inbound silence past SESSION_STALL_MS is
    // a dead session, because a live one always carries at least the
    // ViewerCount keepalive.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      let deliver!: (d: Uint8Array) => void;
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async (cb) => {
          deliver = cb.onDatagram;
        },
        sampleConnectionStats: () => null,
        sampleTimeSync: () => null,
        close: () => {},
      };
      const { cbs, errors } = makeCallbacks();
      const pipeline = new ViewerPipeline(
        'https://relay.test:4433',
        'K7XQ2M',
        {},
        cbs,
        null,
        () => fakeTransport,
      );
      await pipeline.start();

      deliver(configDgram());
      deliver(frameDgram(1, true));
      await vi.advanceTimersByTimeAsync(0);

      await vi.advanceTimersByTimeAsync(SESSION_STALL_MS + 2_000);

      expect(errors.length).toBeGreaterThan(0);
      // Reconnectable, not fatal: no close code means ViewerSession retries.
      expect((errors[0] as Error & { closeCode?: number }).closeCode).toBeUndefined();

      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not fire the session watchdog before anything has ever arrived', async () => {
    // A viewer joining a broadcast whose broadcaster is away receives nothing
    // until the first keepalive. Arming the watchdog from connect time would
    // tear that session down; it arms on the first inbound byte.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async () => {},
        sampleConnectionStats: () => null,
        sampleTimeSync: () => null,
        close: () => {},
      };
      const { cbs, errors } = makeCallbacks();
      const pipeline = new ViewerPipeline(
        'https://relay.test:4433',
        'K7XQ2M',
        {},
        cbs,
        null,
        () => fakeTransport,
      );
      await pipeline.start();
      await vi.advanceTimersByTimeAsync(SESSION_STALL_MS + 10_000);
      expect(errors).toEqual([]);
      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports the delivery mode truthfully, incl. the requested-but-datagrams fallback (R19)', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      const carrier = { streamsOpened: 0, recordsReceived: 0, streamsAborted: 0, malformed: 0 };
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async () => {},
        sampleConnectionStats: () => null,
        sampleTimeSync: () => null,
        sampleCarrierStats: () => ({ ...carrier }),
        close: () => {},
      };
      const { cbs } = makeCallbacks();
      const stats: ViewerStats[] = [];
      cbs.onStats = (s) => stats.push(s);
      const pipeline = new ViewerPipeline(
        'https://relay.test:4433',
        'K7XQ2M',
        { deliveryMode: 'reliable' },
        cbs,
        null,
        () => fakeTransport,
      );
      await pipeline.start();

      // Requested, but no carrier has appeared: the fallback state.
      await vi.advanceTimersByTimeAsync(500);
      expect(stats.at(-1)!.deliveryMode).toBe('reliable-requested');
      expect(stats.at(-1)!.carrierStreams).toBe(0);

      // Carriers observed: the mode is truthfully reliable.
      carrier.streamsOpened = 2;
      carrier.recordsReceived = 40;
      await vi.advanceTimersByTimeAsync(500);
      expect(stats.at(-1)!.deliveryMode).toBe('reliable');
      expect(stats.at(-1)!.carrierStreams).toBe(2);
      expect(stats.at(-1)!.carrierRecords).toBe(40);

      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  // LocalViewerTransport is the object that owns the session in EVERY
  // placement — main thread, viewer worker, and the nested transport worker —
  // so raising the buffer there is what makes the knob reach every path. A
  // fake whose datagrams expose the legacy attribute stands in for Firefox.
  it('raises the incoming datagram buffer on the session it connects (R29)', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      const wt = makeFakeWT(600_000, {}) as unknown as { datagrams: { incomingHighWaterMark: number } };
      wt.datagrams = { incomingHighWaterMark: 1 };
      connectWebTransport.mockResolvedValue(wt);
      readDatagrams.mockReturnValue(new Promise(() => {}));
      const { cbs } = makeCallbacks();
      const stats: ViewerStats[] = [];
      cbs.onStats = (s) => stats.push(s);
      const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, cbs);
      await pipeline.start();
      await vi.advanceTimersByTimeAsync(500);
      expect(wt.datagrams.incomingHighWaterMark).toBe(INCOMING_DATAGRAM_BUFFER);
      expect(stats.at(-1)!.datagramBuffer).toEqual({
        property: 'incomingHighWaterMark',
        requested: INCOMING_DATAGRAM_BUFFER,
        defaultDepth: 1,
        effective: INCOMING_DATAGRAM_BUFFER,
        applied: true,
        // Firefox's shape: the write lands, but on the attribute that is NOT
        // the drop threshold — so the pipeline must not report it as governing.
        governsDrops: false,
      });
      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  // The receive-buffer verdict is transport-owned — only the realm holding the
  // WebTransport can set or read it — so the pipeline must forward it verbatim
  // rather than deriving anything. Null where a transport doesn't report one,
  // because "unknown" and "at the browser default" are different states and
  // only one of them is a problem.
  it('forwards the transport datagram-buffer verdict into ViewerStats (R29)', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      const datagramBuffer = {
        property: 'incomingMaxBufferedDatagrams' as const,
        requested: 256,
        defaultDepth: 8,
        effective: 256,
        applied: true,
        governsDrops: true,
      };
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async () => {},
        sampleConnectionStats: () => null,
        sampleTimeSync: () => null,
        sampleDatagramBuffer: () => datagramBuffer,
        close: () => {},
      };
      const { cbs } = makeCallbacks();
      const stats: ViewerStats[] = [];
      cbs.onStats = (s) => stats.push(s);
      const pipeline = new ViewerPipeline(
        'https://relay.test:4433',
        'K7XQ2M',
        {},
        cbs,
        null,
        () => fakeTransport,
      );
      await pipeline.start();
      await vi.advanceTimersByTimeAsync(500);
      expect(stats.at(-1)!.datagramBuffer).toEqual(datagramBuffer);
      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports null datagramBuffer where the transport reports none (R29)', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async () => {},
        sampleConnectionStats: () => null,
        sampleTimeSync: () => null,
        close: () => {},
      };
      const { cbs } = makeCallbacks();
      const stats: ViewerStats[] = [];
      cbs.onStats = (s) => stats.push(s);
      const pipeline = new ViewerPipeline(
        'https://relay.test:4433',
        'K7XQ2M',
        {},
        cbs,
        null,
        () => fakeTransport,
      );
      await pipeline.start();
      await vi.advanceTimersByTimeAsync(500);
      expect(stats.at(-1)!.datagramBuffer).toBeNull();
      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports datagram delivery when resilient mode was not requested (R19)', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      connectWebTransport.mockResolvedValue(makeFakeWT(600_000, {}));
      readDatagrams.mockReturnValue(new Promise(() => {}));
      const { cbs } = makeCallbacks();
      const stats: ViewerStats[] = [];
      cbs.onStats = (s) => stats.push(s);
      const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, cbs);
      await pipeline.start();
      await vi.advanceTimersByTimeAsync(500);
      expect(stats.at(-1)!.deliveryMode).toBe('datagrams');
      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('surfaces the close code even when the read loop settles before wt.closed', async () => {
    // On a server GC close both the datagram reader and wt.closed settle,
    // in unspecified order. Only wt.closed carries the close code; if the
    // read loop wins the race the viewer must still report code 4000 so
    // ViewerSession shows "broadcast ended" instead of reconnect-looping.
    const wt = makeFakeWT(20, { closeCode: CLOSE_CODE_BROADCAST_ENDED, reason: 'broadcast ended' });
    connectWebTransport.mockResolvedValue(wt);
    readDatagrams.mockResolvedValue(undefined); // read loop ends immediately
    const { cbs, errors, events } = makeCallbacks();
    const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, cbs);
    await pipeline.start();

    await vi.waitFor(() => expect(events).toContain('ended'), { timeout: 2000 });
    expect(errors.some((e) => e.closeCode === CLOSE_CODE_BROADCAST_ENDED)).toBe(true);
  });

  // What Chrome actually delivers: the relay's close
  // code never arrives (wt.closed rejects "Connection lost." with none), so
  // the in-band SessionClosing is the only way the viewer can tell a killed
  // or ended broadcast from a network drop.
  it('reports the in-band notice code when wt.closed carries none', async () => {
    const lost = Object.assign(new Error('Connection lost.'), { source: 'session' });
    const wt = { closed: new Promise((_, rej) => setTimeout(() => rej(lost), 20)), close: vi.fn() } as unknown as WebTransport;
    (wt.closed as Promise<unknown>).catch(() => {});
    connectWebTransport.mockResolvedValue(wt);
    readDatagrams.mockReturnValue(new Promise(() => {}));
    readServerStreams.mockImplementation((_wt: unknown, cb: { onSessionClosing?: (c: number) => void }) => {
      cb.onSessionClosing?.(CLOSE_CODE_TERMINATED_BY_OPERATOR);
      return new Promise(() => {});
    });
    const { cbs, errors, events } = makeCallbacks();
    const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, cbs);
    await pipeline.start();

    await vi.waitFor(() => expect(events).toContain('ended'), { timeout: 2000 });
    expect(errors.map((e) => e.closeCode)).toContain(CLOSE_CODE_TERMINATED_BY_OPERATOR);
  });

  it('reports the notice code when the read loop dies first and wt.closed never settles', async () => {
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    readDatagrams.mockRejectedValue(new Error('Connection lost.'));
    readServerStreams.mockImplementation((_wt: unknown, cb: { onSessionClosing?: (c: number) => void }) => {
      cb.onSessionClosing?.(CLOSE_CODE_BROADCAST_ENDED);
      return new Promise(() => {});
    });
    const { cbs, errors, events } = makeCallbacks();
    const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, cbs);
    await pipeline.start();

    await vi.waitFor(() => expect(events).toContain('ended'), { timeout: 2000 });
    expect(errors.map((e) => e.closeCode)).toContain(CLOSE_CODE_BROADCAST_ENDED);
  });

  it('freezes on a frame-id gap: discards deltas until the next keyframe', async () => {
    // A lost frame (dropped incomplete upstream) leaves a hole in the frameId
    // sequence. Decoding the deltas after the hole renders visible corruption
    // (they reference a frame that never arrived), so the viewer must instead
    // hold the last good frame — discard deltas until the next keyframe.
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    let deliver: ((d: Uint8Array) => void) | null = null;
    readDatagrams.mockImplementation((_wt: unknown, onDatagram: (d: Uint8Array) => void) => {
      deliver = onDatagram;
      return new Promise(() => {}); // session stays up
    });
    const { cbs } = makeCallbacks();
    const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, cbs);
    await pipeline.start();
    const push = deliver as unknown as (d: Uint8Array) => void;

    // Config + contiguous keyframe/deltas all decode.
    push(configDgram());
    push(frameDgram(0, true));
    push(frameDgram(1, false));
    push(frameDgram(2, false));
    await flush();
    expect(decodeSpy).toHaveBeenCalledTimes(3);

    // Frame 3 is lost; deltas 4 and 5 must NOT reach the decoder.
    push(frameDgram(4, false));
    push(frameDgram(5, false));
    await flush();
    expect(decodeSpy).toHaveBeenCalledTimes(3);

    // The next keyframe re-syncs; deltas flow again.
    push(frameDgram(6, true));
    push(frameDgram(7, false));
    await flush();
    expect(decodeSpy).toHaveBeenCalledTimes(5);

    await pipeline.stop();
  });

  it('reports received fps, stall ages and a null connection (R9 M6)', async () => {
    // Fake performance too: the stats window (dt) and the stall ages are
    // computed from performance.now inside the pipeline.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      connectWebTransport.mockResolvedValue(makeFakeWT(600_000, {}));
      let deliver: ((d: Uint8Array) => void) | null = null;
      readDatagrams.mockImplementation((_wt: unknown, onDatagram: (d: Uint8Array) => void) => {
        deliver = onDatagram;
        return new Promise(() => {});
      });
      const { cbs } = makeCallbacks();
      const stats: ViewerStats[] = [];
      cbs.onStats = (s) => stats.push(s);
      const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, cbs);
      await pipeline.start();
      const push = deliver as unknown as (d: Uint8Array) => void;

      push(configDgram());
      push(frameDgram(0, true)); // keyframe → also stamps the keyframe age
      push(frameDgram(1, false));

      await vi.advanceTimersByTimeAsync(500); // fire the stats interval
      const last = stats.at(-1);
      expect(last).toBeDefined();
      // Two complete frames over the 500 ms window.
      expect(last!.receivedFps).toBeCloseTo(2 / 0.5, 3);
      // Both frames arrived at t≈0; the stats tick ran at t=500.
      expect(last!.timeSinceLastFrameMs).toBeCloseTo(500, 0);
      expect(last!.lastKeyframeAgeMs).toBeCloseTo(500, 0);
      // Main-thread path (no RenderSink) → renderedFps is unknowable here,
      // and no sink means no renderer kind either.
      expect(last!.renderedFps).toBeNull();
      expect(last!.renderer).toBeNull();
      // These tests stub `window`, so the pipeline detects the main-thread
      // context, with the default in-process transport.
      expect(last!.pipelineContext).toBe('main-thread');
      expect(last!.transport).toBe('in-process');
      // The fake WebTransport has no getStats → null, never a throw.
      expect(last!.connection).toBeNull();
      // The drift metric is null before any decoded frame (the mocked
      // decoder never emits), and the field must ride every stats tick.
      expect(last!.liveEdgeDriftMs).toBeNull();
      // Frame dimensions come from decoded frames, so they're null here too.
      expect(last!.frameWidth).toBeNull();
      expect(last!.frameHeight).toBeNull();
      // Absolute latency + self-owned RTT stay null against a relay /
      // transport that never answers time sync (older server: no regression).
      expect(last!.capToRenderMs).toBeNull();
      expect(last!.timeSyncRttMs).toBeNull();

      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts self-received video bytes: datagrams + keyframe stream messages', async () => {
    // "Video bitrate (recv)" is derived from this counter — the viewer counts
    // what it receives itself because WebTransport.getStats() ships in no
    // browser, mirroring the broadcaster's bytesSent.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      connectWebTransport.mockResolvedValue(makeFakeWT(600_000, {}));
      let deliver: ((d: Uint8Array) => void) | null = null;
      readDatagrams.mockImplementation((_wt: unknown, onDatagram: (d: Uint8Array) => void) => {
        deliver = onDatagram;
        return new Promise(() => {});
      });
      let deliverKf: ((kf: unknown) => void) | null = null;
      readServerStreams.mockImplementation((_wt: unknown, cb: { onKeyframe: (kf: unknown) => void }) => {
        deliverKf = cb.onKeyframe;
        return new Promise(() => {});
      });
      const { cbs } = makeCallbacks();
      const stats: ViewerStats[] = [];
      cbs.onStats = (s) => stats.push(s);
      const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, cbs);
      await pipeline.start();
      const push = deliver as unknown as (d: Uint8Array) => void;
      const pushKf = deliverKf as unknown as (kf: unknown) => void;

      const d1 = configDgram();
      const d2 = frameDgram(0, true);
      const d3 = frameDgram(1, false);
      push(d1);
      push(d2);
      push(d3);
      // streamBytes is the whole StreamFrame message as read off the wire
      // (header + config + payload) — the sender-side msg.length mirror.
      pushKf({ frameId: 2, timestampUs: 2000n, config: null, data: new Uint8Array([9]), streamBytes: 240 });

      await vi.advanceTimersByTimeAsync(500); // one stats tick
      const last = stats.at(-1)!;
      expect(last.videoBytesReceived).toBe(d1.byteLength + d2.byteLength + d3.byteLength + 240);

      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('computes absolute capture→render latency from both clock legs (R5 Q2)', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      // A fake transport supplies this leg's clock sync; the broadcaster leg
      // arrives as a ClockMapping datagram through the normal datagram path.
      let tcb: ViewerTransportCallbacks | null = null;
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async (cb) => {
          tcb = cb;
        },
        sampleConnectionStats: () => null,
        sampleTimeSync: () => ({ offsetUs: 1_000_000n, rttMs: 5, timeOriginMs: timeOriginMs() }),
        close: () => {},
      };
      const { cbs } = makeCallbacks();
      const stats: ViewerStats[] = [];
      cbs.onStats = (s) => stats.push(s);
      const pipeline = new ViewerPipeline(
        'https://relay.test:4433',
        'K7XQ2M',
        {},
        cbs,
        null,
        () => fakeTransport,
      );
      await pipeline.start();

      // Broadcaster leg: relayUs = timestampUs + 2_000_000.
      (tcb as unknown as ViewerTransportCallbacks).onDatagram(encodeClockMapping(2_000_000n));

      // Choose the frame timestamp so the true latency is exactly 250 ms:
      //   (nowUs + viewerOffset) − (ts + broadcastOffset) = 250_000
      const nowUsV = BigInt(Math.round(performance.now() * 1000));
      const ts = Number(nowUsV + 1_000_000n - 2_000_000n - 250_000n);
      decoderCbs.value!.onDecoded({
        frame: { timestamp: ts, displayWidth: 1920, displayHeight: 1080 },
        captureTimestampUs: ts,
        decodeStartMs: 0,
        decodeEndMs: 1,
      });

      await vi.advanceTimersByTimeAsync(500); // one stats tick
      const last = stats.at(-1)!;
      expect(last.capToRenderMs).toBeCloseTo(250, 0);
      expect(last.timeSyncRttMs).toBe(5);
      expect(last.liveEdgeDriftMs).toBe(0); // single sample IS the baseline
      // The decoded frame's own dimensions ride the stats (trust the
      // VideoFrame in hand, not track metadata).
      expect(last.frameWidth).toBe(1920);
      expect(last.frameHeight).toBe(1080);

      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  // #376: a frame whose parity arrived before its data kept timestamp 0, so
  // both latency metrics read the broadcaster tab's age (seconds to 48 min)
  // and telemetry recorded it permanently. The source guard publishes null for
  // a reading above MAX_PLAUSIBLE_LATENCY_MS, and passes a large-but-plausible
  // one through untouched (not clamped).
  describe('latency plausibility guard', () => {
    async function latencyHarness() {
      let tcb: ViewerTransportCallbacks | null = null;
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async (cb) => {
          tcb = cb;
        },
        sampleConnectionStats: () => null,
        sampleTimeSync: () => ({ offsetUs: 1_000_000n, rttMs: 5, timeOriginMs: timeOriginMs() }),
        close: () => {},
      };
      const { cbs } = makeCallbacks();
      const stats: ViewerStats[] = [];
      cbs.onStats = (s) => stats.push(s);
      const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, cbs, null, () => fakeTransport);
      await pipeline.start();
      // Broadcaster leg: relayUs = timestampUs + 2_000_000.
      (tcb as unknown as ViewerTransportCallbacks).onDatagram(encodeClockMapping(2_000_000n));
      // A timestamp whose capture→render latency is exactly latencyMs right now.
      const tsFor = (latencyMs: number) =>
        Number(BigInt(Math.round(performance.now() * 1000)) + 1_000_000n - 2_000_000n - BigInt(latencyMs * 1000));
      const decode = (ts: number) =>
        decoderCbs.value!.onDecoded({
          frame: { timestamp: ts, displayWidth: 1920, displayHeight: 1080 },
          captureTimestampUs: ts,
          decodeStartMs: 0,
          decodeEndMs: 1,
        });
      return { pipeline, stats, tsFor, decode };
    }

    it('publishes null, not the bogus number, for a timestamp-0 frame', async () => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
      });
      try {
        // The tab has been open for three minutes: a timestamp-0 frame now
        // reads ~180 s on both metrics, past the two-minute bound.
        await vi.advanceTimersByTimeAsync(180_000);
        const { pipeline, stats, tsFor, decode } = await latencyHarness();
        decode(tsFor(250));
        decode(0);

        await vi.advanceTimersByTimeAsync(500); // one stats tick
        const last = stats.at(-1)!;
        expect(last.capToRenderMs).toBeNull();
        expect(last.liveEdgeDriftMs).toBeNull();

        await pipeline.stop();
      } finally {
        vi.useRealTimers();
      }
    });

    // A Deep buffer at its 30 s maximum (MAX_DVR_BUFFER_MS) reads a little
    // over 30 s on every sample. That is a real latency and must publish.
    it('passes a 30 s Deep-buffer reading through unclamped', async () => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
      });
      try {
        const { pipeline, stats, tsFor, decode } = await latencyHarness();
        decode(tsFor(250));
        decode(tsFor(MAX_DVR_BUFFER_MS + 400));

        await vi.advanceTimersByTimeAsync(500); // one stats tick
        const last = stats.at(-1)!;
        expect(last.capToRenderMs).toBeCloseTo(MAX_DVR_BUFFER_MS + 400, 0);
        expect(last.liveEdgeDriftMs).toBeCloseTo(MAX_DVR_BUFFER_MS + 150, 0);
        expect(MAX_PLAUSIBLE_LATENCY_MS).toBeGreaterThanOrEqual(4 * MAX_DVR_BUFFER_MS);

        await pipeline.stop();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('samples A/V skew at presentation via the render sink, not at decode', async () => {
    // The paced sink holds a frame for the playout offset, so sampling skew at
    // decode reads the buffer depth as skew. On the render-sink (worker) path
    // the pipeline installs a presentation observer and does NOT sample at
    // decode — the sink fires the observer when the frame is on screen.
    resetAvSync();
    // An audio clock: at local 0 the speaker is playing broadcaster ts 1.000 s.
    notePlayhead({ heardUs: 1_000_000, atEpochMs: timeOriginMs() }, 0);

    let observer: ((ts: number, at: number) => void) | null = null;
    const draws: number[] = [];
    const sink = {
      kind: 'webgl' as const,
      setPresentationObserver: (o: ((ts: number, at: number) => void) | null) => {
        observer = o;
      },
      draw: (f: { timestamp: number; close?: () => void }) => {
        draws.push(f.timestamp);
        f.close?.();
      },
      drawnFrames: () => draws.length,
    };
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    readDatagrams.mockReturnValue(new Promise(() => {}));
    const { cbs } = makeCallbacks();
    const pipeline = new ViewerPipeline(
      'https://relay.test:4433',
      'K7XQ2M',
      {},
      cbs,
      sink as unknown as RenderSink,
    );
    await pipeline.start();
    expect(observer).toBeTypeOf('function'); // observer installed at start

    // A decoded frame stamped 1.050 s reaches the sink but is NOT sampled yet.
    decoderCbs.value!.onDecoded({
      frame: { timestamp: 1_050_000, displayWidth: 640, displayHeight: 480 },
      decodeStartMs: 0,
      decodeEndMs: 1,
    });
    expect(draws).toEqual([1_050_000]);
    expect(getAvSkewMs(0)).toBeNull(); // decode did not sample skew

    // The sink presents the frame (its own clock): skew is sampled now, and
    // reads video − audio = 50 ms, not the buffering depth. Read on the same
    // clock the observer was given — a skew is only a reading while it is
    // fresh.
    observer!(1_050_000, 0);
    expect(getAvSkewMs(0)).toBeCloseTo(50, 0);

    await pipeline.stop();
    resetAvSync();
  });

  it('samples A/V skew at decode on the main-thread fallback (no render sink)', async () => {
    // Without a paced sink the frame is drawn on arrival, so decode ≈ present
    // and decode-time sampling is correct there.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      resetAvSync();
      notePlayhead({ heardUs: 1_000_000, atEpochMs: timeOriginMs() }, 0);
      connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
      readDatagrams.mockReturnValue(new Promise(() => {}));
      const { cbs } = makeCallbacks();
      const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, cbs); // no sink
      await pipeline.start();

      decoderCbs.value!.onDecoded({
        frame: { timestamp: 1_050_000, displayWidth: 640, displayHeight: 480 },
        decodeStartMs: 0,
        decodeEndMs: 1,
      });
      // performance.now() is 0 under fake timers, matching the mapping anchor.
      expect(getAvSkewMs()).toBeCloseTo(50, 0);

      await pipeline.stop();
      resetAvSync();
    } finally {
      vi.useRealTimers();
    }
  });

  it('translates a TimeSync sample from another clock domain (nested transport worker)', async () => {
    // The TimeSync estimator runs inside the nested transport worker, whose
    // performance.now() counts from its own timeOrigin — set at worker
    // creation. A reconnect mid-view (the resilient-mode toggle, a 4002
    // rollout drain, any auto-reconnect) spawns a fresh transport worker
    // minutes after the viewer worker, and applying its offset to the viewer
    // worker's now() would inflate capture→render by exactly that gap.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    try {
      const WORKER_AGE_GAP_MS = 180_000; // transport worker born 3 min into the view
      let tcb: ViewerTransportCallbacks | null = null;
      const fakeTransport: ViewerTransport = {
        kind: 'worker',
        connect: async (cb) => {
          tcb = cb;
        },
        sampleConnectionStats: () => null,
        sampleTimeSync: () => ({
          offsetUs: 1_000_000n,
          rttMs: 5,
          timeOriginMs: timeOriginMs() + WORKER_AGE_GAP_MS,
        }),
        close: () => {},
      };
      const { cbs } = makeCallbacks();
      const stats: ViewerStats[] = [];
      cbs.onStats = (s) => stats.push(s);
      const pipeline = new ViewerPipeline(
        'https://relay.test:4433',
        'K7XQ2M',
        {},
        cbs,
        null,
        () => fakeTransport,
      );
      await pipeline.start();

      // Broadcaster leg: relayUs = timestampUs + 2_000_000.
      (tcb as unknown as ViewerTransportCallbacks).onDatagram(encodeClockMapping(2_000_000n));

      // The offset maps the TRANSPORT WORKER's clock to the relay clock:
      //   relayUs = (viewerNowUs − gapUs) + offsetUs
      // Choose the frame timestamp so the true latency is exactly 250 ms.
      const nowUsV = BigInt(Math.round(performance.now() * 1000));
      const relayNowUs = nowUsV - BigInt(WORKER_AGE_GAP_MS) * 1000n + 1_000_000n;
      const ts = Number(relayNowUs - 2_000_000n - 250_000n);
      decoderCbs.value!.onDecoded({
        frame: { timestamp: ts, displayWidth: 1920, displayHeight: 1080 },
        captureTimestampUs: ts,
        decodeStartMs: 0,
        decodeEndMs: 1,
      });

      await vi.advanceTimersByTimeAsync(500); // one stats tick
      const last = stats.at(-1)!;
      // Cross-domain math without the rebase reads ≈ WORKER_AGE_GAP_MS + 250.
      expect(last.capToRenderMs).toBeCloseTo(250, 0);

      await pipeline.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('recovers delta flow after a broadcaster restart (stream keyframe resets the reassembler watermark)', async () => {
    // Keyframes ride streams, so the reassembler's datagram-keyframe watermark
    // reset never fires in practice. After a restart (frameIds reset to 0), the
    // stream keyframe must reset the watermark or every new-session delta is
    // dropped as late — keyframe-only 2 fps playback.
    connectWebTransport.mockResolvedValue(makeFakeWT(600_000, {}));
    let deliver: ((d: Uint8Array) => void) | null = null;
    readDatagrams.mockImplementation((_wt: unknown, onDatagram: (d: Uint8Array) => void) => {
      deliver = onDatagram;
      return new Promise(() => {});
    });
    let deliverKf: ((kf: unknown) => void) | null = null;
    readServerStreams.mockImplementation((_wt: unknown, cb: { onKeyframe: (kf: unknown) => void }) => {
      deliverKf = cb.onKeyframe;
      return new Promise(() => {});
    });
    const { cbs } = makeCallbacks();
    const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, cbs);
    await pipeline.start();
    const push = deliver as unknown as (d: Uint8Array) => void;
    const pushKf = deliverKf as unknown as (kf: unknown) => void;

    // Old session: watermark climbs to 100001.
    push(configDgram());
    push(frameDgram(100_000, true));
    push(frameDgram(100_001, false));
    await flush();
    expect(decodeSpy).toHaveBeenCalledTimes(2);

    // Broadcaster restart: the new session's keyframe (id 3) arrives over the
    // reliable stream, then its deltas arrive as datagrams.
    pushKf({ frameId: 3, timestampUs: 3000n, config: null, data: new Uint8Array([9]), streamBytes: 25 });
    push(frameDgram(4, false));
    push(frameDgram(5, false));

    // The reorder buffer holds the backwards-jump keyframe for the delta-gap
    // grace before jumping; real timers drive its tick.
    await vi.waitFor(() => expect(decodeSpy).toHaveBeenCalledTimes(5), { timeout: 2000 });

    await pipeline.stop();
  });

  it('fails without a close code when the session drops abruptly', async () => {
    // A transient drop (no clean close) must take the reconnect path:
    // an error with no closeCode.
    const wt = makeFakeWT(60_000, {}); // closed never settles in this test
    connectWebTransport.mockResolvedValue(wt);
    readDatagrams.mockRejectedValue(new Error('connection lost'));
    const { cbs, errors, events } = makeCallbacks();
    const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, cbs);
    await pipeline.start();

    await vi.waitFor(() => expect(events).toContain('ended'), { timeout: 2000 });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((e) => e.closeCode === undefined)).toBe(true);
  });
});

describe('ViewerPipeline software decode fallback', () => {
  it('ignores a failure from the decoder it already replaced', async () => {
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    let deliver: ((d: Uint8Array) => void) | null = null;
    readDatagrams.mockImplementation((_wt: unknown, onDatagram: (d: Uint8Array) => void) => {
      deliver = onDatagram;
      return new Promise(() => {});
    });
    let rejectConfigure!: (e: Error) => void;
    configureSpy.mockReturnValueOnce(new Promise((_, reject) => (rejectConfigure = reject)));
    const rec = makeCallbacks();
    const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, rec.cbs);
    await pipeline.start();
    const push = deliver as unknown as (d: Uint8Array) => void;
    push(configDgram());
    push(frameDgram(1, true));
    await flush();

    // The hardware decoder errors while its configure() is still pending:
    // the pipeline swaps in a software decoder…
    const hardware = decoderCbs.value as unknown as { onError: (e: Error) => void };
    hardware.onError(new Error('hardware decoder failed'));
    // …and then the abandoned configure() rejects.
    rejectConfigure(new DOMException('closed', 'InvalidStateError') as unknown as Error);
    await flush();

    expect(rec.errors).toEqual([]);
    await pipeline.stop();
  });
});

describe('ViewerPipeline closed during connect', () => {
  it('arms no timers when the session ended before connect() returned', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      const fakeTransport: ViewerTransport = {
        kind: 'in-process',
        connect: async (cb) => {
          cb.onClosed({ closeCode: CLOSE_CODE_BROADCAST_ENDED, message: 'broadcast ended' });
        },
        sampleConnectionStats: () => null,
        sampleTimeSync: () => null,
        close: () => {},
      };
      const rec = makeCallbacks();
      let statsAfterEnd = 0;
      rec.cbs.onStats = () => {
        if (rec.events.includes('ended')) statsAfterEnd++;
      };
      const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, rec.cbs, null, () => fakeTransport);
      await pipeline.start();
      await vi.advanceTimersByTimeAsync(5000);
      expect(rec.events).toContain('ended');
      expect(statsAfterEnd).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

// An AVCC length prefix for a 256–511-byte NAL is 00 00 01 xx, which looks
// like an Annex-B start code; the config, not the frame, decides the format.
describe('ViewerPipeline H.264 format', () => {
  it('keeps the avcC description when a keyframe starts with a start-code-like prefix', async () => {
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    let deliver: ((d: Uint8Array) => void) | null = null;
    readDatagrams.mockImplementation((_wt: unknown, onDatagram: (d: Uint8Array) => void) => {
      deliver = onDatagram;
      return new Promise(() => {});
    });
    const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, makeCallbacks().cbs);
    await pipeline.start();
    const avcC = new Uint8Array([
      0x01, 0x42, 0xe0, 0x2a, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x42, 0xe0, 0x2a, 0x01, 0x00, 0x02, 0x68, 0xce,
    ]);
    const nal = new Uint8Array(300).fill(0x65);
    const frame = new Uint8Array(304);
    new DataView(frame.buffer).setUint32(0, nal.length);
    frame.set(nal, 4);
    const push = deliver as unknown as (d: Uint8Array) => void;
    push(encodeDecoderConfig({ codec: 'avc1.42E02A', extradata: avcC }));
    push(encodeVideoChunk({ keyframe: true, frameId: 1, chunkIndex: 0, chunkCount: 1, timestampUs: 1000n }, frame));
    await flush();
    await pipeline.stop();

    expect(configureSpy).toHaveBeenCalledTimes(1);
    const config = configureSpy.mock.calls[0][0] as VideoDecoderConfig;
    expect(config.description).toBeDefined();
  });
});

// The viewer's audio lane is strictly additive. It is built lazily on the first
// audio message, never built at all without an audio consumer or an
// AudioDecoder, and its absence is annotated rather than fatal — video is
// untouched in every case.
describe('ViewerPipeline audio lane', () => {
  function audioFrameDgram(seq: number): Uint8Array {
    return encodeAudioFrame({ seq, timestampUs: BigInt(seq * 20_000) }, new Uint8Array([1, 2, 3]));
  }
  function audioConfigDgram(): Uint8Array {
    return encodeAudioConfig({
      codec: 'opus',
      sampleRate: 48000,
      channels: 2,
      description: new Uint8Array(0),
    });
  }

  async function runWith(
    cbs: ViewerCallbacks,
    feed: (deliver: (d: Uint8Array) => void) => void,
  ): Promise<ViewerStats> {
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    let deliver: ((d: Uint8Array) => void) | null = null;
    readDatagrams.mockImplementation((_wt: unknown, onDatagram: (d: Uint8Array) => void) => {
      deliver = onDatagram;
      return new Promise(() => {});
    });
    let latest: ViewerStats | null = null;
    const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, {
      ...cbs,
      onStats: (s) => {
        latest = s;
      },
    });
    await pipeline.start();
    feed(deliver as unknown as (d: Uint8Array) => void);
    await flush();
    // Force a stats publication without waiting out the 500 ms timer.
    (pipeline as unknown as { publishStats(): void }).publishStats();
    await pipeline.stop();
    return latest!;
  }

  it('stays absent for a video-only stream', async () => {
    const { cbs } = makeCallbacks();
    const stats = await runWith({ ...cbs, onAudioChunk: () => {} }, (deliver) => {
      deliver(configDgram());
      deliver(frameDgram(0, true));
    });
    expect(stats.audioState).toBe('absent');
    expect(stats.audioPacketsReceived).toBe(0);
  });

  // A scope without AudioDecoder plays video-only and says so, rather than
  // erroring or changing pipeline placement.
  it('annotates unsupported when the scope has no AudioDecoder', async () => {
    // jsdom has no AudioDecoder — exactly the shape being tested.
    const { cbs, errors } = makeCallbacks();
    const chunks: unknown[] = [];
    const stats = await runWith({ ...cbs, onAudioChunk: (c) => chunks.push(c) }, (deliver) => {
      deliver(audioConfigDgram());
      deliver(audioFrameDgram(0));
    });
    expect(stats.audioState).toBe('unsupported');
    // Audio still counted as received (it IS in the stream), just not decoded.
    expect(stats.audioPacketsReceived).toBe(1);
    expect(stats.audioPacketsDecoded).toBe(0);
    expect(chunks).toHaveLength(0);
    // Never an error: video plays on.
    expect(errors).toHaveLength(0);
  });

  it('never builds a lane when the consumer takes no audio', async () => {
    const { cbs, errors } = makeCallbacks();
    // No onAudioChunk at all.
    const stats = await runWith(cbs, (deliver) => {
      deliver(audioConfigDgram());
      deliver(audioFrameDgram(0));
    });
    expect(stats.audioState).toBe('absent');
    // The reassembler still demuxes (cheap, and the counter is honest)…
    expect(stats.audioPacketsReceived).toBe(1);
    // …but nothing was built and nothing failed.
    expect(errors).toHaveLength(0);
  });
});

// Counters survive their owner's deletion. Reading the decode counters
// straight off the live lane, nulling it on error would leave the overlay
// reporting "State: Error, decoded 0, format —" — which reads as "audio never
// worked" rather than "audio worked, then died", inverting the diagnosis on
// the one screen used to debug it.
describe('ViewerPipeline audio stats survive lane death', () => {
  // A drivable AudioDecoder: configure succeeds, each decode emits one
  // AudioData-like, and the test can fire the error callback on demand.
  function stubAudioDecoder() {
    const handles: { output: (d: unknown) => void; error: (e: Error) => void }[] = [];
    class FakeAudioDecoder {
      state = 'unconfigured';
      private cbs: { output: (d: unknown) => void; error: (e: Error) => void };
      constructor(cbs: { output: (d: unknown) => void; error: (e: Error) => void }) {
        this.cbs = cbs;
        handles.push(cbs);
      }
      configure() {
        this.state = 'configured';
      }
      decode() {
        this.cbs.output({
          timestamp: 0,
          sampleRate: 48000,
          numberOfChannels: 2,
          numberOfFrames: 960,
          copyTo: () => {},
          close: () => {},
        });
      }
      close() {
        this.state = 'closed';
      }
    }
    vi.stubGlobal('AudioDecoder', FakeAudioDecoder);
    vi.stubGlobal(
      'EncodedAudioChunk',
      class {
        constructor(init: unknown) {
          Object.assign(this, init);
        }
      },
    );
    return handles;
  }

  it('reports what a dead lane decoded, not zeros', async () => {
    const handles = stubAudioDecoder();
    connectWebTransport.mockResolvedValue(makeFakeWT(60_000, {}));
    let deliver: ((d: Uint8Array) => void) | null = null;
    readDatagrams.mockImplementation((_wt: unknown, onDatagram: (d: Uint8Array) => void) => {
      deliver = onDatagram;
      return new Promise(() => {});
    });

    let latest: ViewerStats | null = null;
    const { cbs } = makeCallbacks();
    const pipeline = new ViewerPipeline('https://relay.test:4433', 'K7XQ2M', {}, {
      ...cbs,
      onAudioChunk: () => {},
      onStats: (s) => {
        latest = s;
      },
    });
    await pipeline.start();
    const send = deliver as unknown as (d: Uint8Array) => void;

    // Audio works: config + three packets decode cleanly.
    send(encodeAudioConfig({ codec: 'opus', sampleRate: 48000, channels: 2, description: new Uint8Array(0) }));
    for (let i = 0; i < 3; i++) {
      send(encodeAudioFrame({ seq: i, timestampUs: BigInt(i * 20_000) }, new Uint8Array([1, 2, 3])));
    }
    await flush();
    (pipeline as unknown as { publishStats(): void }).publishStats();
    expect(latest!.audioState).toBe('active');
    expect(latest!.audioPacketsDecoded).toBe(3);

    // …then the decoder dies mid-stream.
    expect(handles).toHaveLength(1);
    handles[0].error(new Error('decoder exploded'));
    await flush();
    (pipeline as unknown as { publishStats(): void }).publishStats();

    // The lane is gone and annotated — but what it DID must survive, or the
    // overlay says "audio never worked".
    expect(latest!.audioState).toBe('error');
    expect(latest!.audioPacketsDecoded).toBe(3);
    expect(latest!.audioCodec).toBe('opus');
    expect(latest!.audioSampleRate).toBe(48000);
    expect(latest!.audioChannels).toBe(2);

    // Packets keep arriving; they must not rebuild a lane that can never be
    // configured again (the config is deduplicated) and reads as "active".
    send(encodeAudioFrame({ seq: 3, timestampUs: 60_000n }, new Uint8Array([1, 2, 3])));
    await flush();
    (pipeline as unknown as { publishStats(): void }).publishStats();
    expect(latest!.audioState).toBe('error');
    expect(latest!.audioPacketsDecoded).toBe(3);
    await pipeline.stop();
  });
});

// The relay states the served mode once at join, because a ring-replayed GOP
// is byte-identical on the wire to a live one and nothing the viewer can
// observe would tell the two apart. The ack records the grant; a denial walks
// the deep playout floor back, since against a relay that cannot keep it
// filled it is pure latency.
describe('ViewerPipeline delivery ack', () => {
  afterEach(() => setDvrGranted(false));

  async function runWithAck(ack: Uint8Array | null) {
    let deliver!: (d: Uint8Array) => void;
    const fakeTransport: ViewerTransport = {
      kind: 'in-process',
      connect: async (cb) => {
        deliver = cb.onDatagram;
      },
      sampleConnectionStats: () => null,
      sampleTimeSync: () => null,
      close: () => {},
    };
    const { cbs } = makeCallbacks();
    const stats: ViewerStats[] = [];
    cbs.onStats = (s) => stats.push(s);
    const pipeline = new ViewerPipeline(
      'https://relay.test:4433',
      'K7XQ2M',
      { deliveryMode: 'reliable' },
      cbs,
      null,
      () => fakeTransport,
    );
    await pipeline.start();
    if (ack) deliver(ack);
    return { pipeline, stats, deliver };
  }

  it('reports ring-backed delivery and deepens the playout floor', async () => {
    const { pipeline, stats } = await runWithAck(encodeDeliveryAck('dvr', 3000));
    expect(getDvrGranted()).toBe(true);
    await new Promise((r) => setTimeout(r, 600)); // one stats tick
    const s = stats.at(-1);
    expect(s?.deliveryMode).toBe('dvr');
    expect(s?.dvrBufferMs).toBe(3000);
    await pipeline.stop();
  });

  it('does not deepen the buffer when the relay serves plain carriers', async () => {
    const { pipeline } = await runWithAck(encodeDeliveryAck('reliable', 0));
    expect(getDvrGranted()).toBe(false);
    await pipeline.stop();
  });

  it('survives a malformed ack without breaking playback', async () => {
    // A diagnostics message must never be able to take the stream down.
    const bad = new Uint8Array([0x01, 0x0c, 0x09, 0x00, 0x00]);
    const { pipeline, deliver } = await runWithAck(bad);
    expect(getDvrGranted()).toBe(false);
    deliver(configDgram());
    deliver(frameDgram(1, true));
    await pipeline.stop();
  });
});
