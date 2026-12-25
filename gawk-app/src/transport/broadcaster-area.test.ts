// R102 (docs/105 PA1): what leaves a broadcast that shares part of a screen.
// The real pipeline, AreaStream and FramePreprocessor over a fake encoder,
// frames that remember where their pixels came from, and a fake transport.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const h = vi.hoisted(() => ({
  wts: [] as Array<{ die: () => void }>,
  encoders: [] as Array<{
    config: { width: number; height: number };
    disposed: boolean;
    encoded: Array<{ frame: any; key: boolean }>;
  }>,
  frameCb: { value: null as null | ((frame: unknown) => void) },
  constraints: [] as MediaTrackConstraints[],
  configureGate: { value: null as Promise<void> | null },
  audioStarts: { value: 0 },
  keyframes: [] as number[],
  keyEnded: { value: null as null | ((gop: number, outcome: string, bytes: number) => void) },
  keyOutcome: { value: 'sent' },
}));

vi.mock('./connection', () => ({
  connectWebTransport: async () => {
    let die = () => {};
    const closed = new Promise((res) => (die = () => res({ closeCode: 4002 })));
    h.wts.push({ die: () => die() });
    // The announce (K7XQ2M) and a resume token, so the pipeline may resume.
    const message = (bytes: number[]) =>
      new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(bytes));
          c.close();
        },
      });
    return {
      closed,
      incomingUnidirectionalStreams: new ReadableStream({
        start(c) {
          c.enqueue(message([0x01, 0x03, 0x06, 0x4b, 0x37, 0x58, 0x51, 0x32, 0x4d]));
          c.enqueue(message([0x01, 0x09, 16, ...new Array(16).fill(7)]));
        },
      }),
      datagrams: { maxDatagramSize: 1200 },
      close: vi.fn(),
    };
  },
  bytesToHex: () => 'beef',
  readDatagrams: () => new Promise(() => {}),
  DatagramSender: class {
    send = () => Promise.resolve();
    close = () => {};
  },
}));

vi.mock('./keyframe-sender', () => ({
  KeyframeSender: class {
    counters = { sent: 0, failed: 0, superseded: 0, bytesSent: 0, carriersOpened: 0, carriersAborted: 0 };
    constructor(o: { events: { ended: (gop: number, outcome: string, bytes: number) => void } }) {
      h.keyEnded.value = o.events.ended;
    }
    attach() {}
    detach() {}
    missed() {}
    setLane() {}
    setCarrierLane() {}
    deltasBlocked() {
      return false;
    }
    produce(gop: number) {
      h.keyframes.push(gop);
      const outcome = h.keyOutcome.value;
      queueMicrotask(() => h.keyEnded.value?.(gop, outcome, 10));
    }
  },
}));

vi.mock('./carrier-sender', async (orig) => ({
  ...(await orig<typeof import('./carrier-sender')>()),
  CarrierSender: class {
    counters = { recordsShed: 0 };
  },
}));

vi.mock('../media/audio-lane', () => ({
  audioLaneSupported: () => true,
  startAudioLane: () => {
    h.audioStarts.value++;
    return { stop: () => {}, getStats: () => null };
  },
}));

vi.mock('../media/capture', () => ({ startCapture: vi.fn(), stopCapture: vi.fn() }));

vi.mock('../media/encoder', () => ({
  Encoder: class {
    disposed = false;
    encoded: Array<{ frame: any; key: boolean }> = [];
    config: any;
    private cbs: any;
    private force = false;
    private lastKey = -Infinity;
    constructor(config: any, cbs: any) {
      this.config = config;
      this.cbs = cbs;
      h.encoders.push(this as any);
    }
    async configure() {
      if (h.configureGate.value) await h.configureGate.value;
      return { ...this.config, codec: 'fake', acceleration: 'hardware', variantLabel: '' };
    }
    forceNextKeyframe() {
      this.force = true;
    }
    encode(frame: any) {
      const key = this.force || frame.timestamp - this.lastKey >= 500_000;
      this.force = false;
      if (key) this.lastKey = frame.timestamp;
      this.encoded.push({ frame, key });
      this.cbs.onEncoded({
        chunk: { type: key ? 'key' : 'delta', timestamp: frame.timestamp, byteLength: 4, copyTo: () => {} },
        encodeStartMs: 0,
        encodeEndMs: 0,
      });
      return true;
    }
    get queueSize() {
      return 0;
    }
    dispose() {
      this.disposed = true;
    }
  },
}));

// A frame that knows which pixels of the source it shows, and when they were
// captured.
class FakeFrame {
  timestamp: number;
  displayWidth: number;
  displayHeight: number;
  shows: Rect;
  shot: string;
  closed = false;
  constructor(source: any, init: { timestamp: number }) {
    this.timestamp = init.timestamp;
    this.displayWidth = source.displayWidth ?? source.width;
    this.displayHeight = source.displayHeight ?? source.height;
    this.shows = source.shows;
    this.shot = source.shot;
  }
  clone() {
    if (this.closed) throw new Error('clone of a closed frame');
    return new FakeFrame(this, this);
  }
  close() {
    this.closed = true;
  }
}

class FakeCanvas {
  width: number;
  height: number;
  shows: Rect = { x: 0, y: 0, width: 0, height: 0 };
  shot = '';
  constructor(w: number, hgt: number) {
    this.width = w;
    this.height = hgt;
  }
  getContext() {
    return {
      drawImage: (src: any, ...a: number[]) => {
        if (src.closed) throw new Error('draw of a closed frame');
        this.shot = src.shot;
        this.shows = a.length === 8 ? { x: a[0], y: a[1], width: a[2], height: a[3] } : src.shows;
      },
    };
  }
}

import { BroadcastPipeline, type BroadcastCallbacks, type BroadcastStats } from './broadcaster';
import { SETTLE_MS, STILL_MS } from './area-stream';
import { areaCaptureConfig, DEFAULT_CAPTURE_CONFIG } from '../media/types';
import { FramePreprocessor, type AreaCrop } from '../media/preprocess';
import type { AreaChoice } from '../media/area';
import type { FramerateSelection, ResolutionSelection } from '../media/ladder';

const WIDE = { width: 5120, height: 1440 };
const MIDDLE: AreaChoice = { rect: { left: 0.25, top: 0, width: 0.5, height: 1 }, source: WIDE };
const RIGHT: AreaChoice = { rect: { left: 0.5, top: 0, width: 0.5, height: 1 }, source: WIDE };
const SMALL: AreaChoice = { rect: { left: 0, top: 0, width: 0.25, height: 0.5 }, source: WIDE };

const now = () => Date.now();
const made: FakeFrame[] = [];
let needed = 0;
let stats: BroadcastStats[] = [];
let pipeline: BroadcastPipeline;

// Delivers a frame, as captured by `shot`.
function deliver(shot: string, size = WIDE) {
  const f = new FakeFrame(
    { ...size, shows: { x: 0, y: 0, ...size }, shot },
    { timestamp: Math.round(now() * 1000) },
  );
  made.push(f);
  h.frameCb.value!(f);
  return f;
}

const sent = () => h.encoders.flatMap((e) => e.encoded).map(({ frame, key }) => ({ shot: frame.shot, shows: frame.shows, key }));
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function start(
  opts: { selection?: ResolutionSelection; fps?: FramerateSelection; area?: boolean; audio?: boolean; crop?: AreaCrop } = {},
) {
  const base = { ...DEFAULT_CAPTURE_CONFIG, audio: opts.audio ?? false };
  const cbs: BroadcastCallbacks = {
    onSourceStream: () => {},
    onEncoderConfigured: () => {},
    onCapturePathChosen: () => {},
    onStats: (s) => stats.push(s),
    onError: (e) => {
      throw e;
    },
    onEnded: () => {},
    onAreaNeeded: () => needed++,
  };
  pipeline = new BroadcastPipeline(
    opts.area === false ? base : areaCaptureConfig(base, opts.crop),
    'https://relay.test:4433',
    {},
    cbs,
    undefined,
    now,
    async () => ({
      capturePath: 'mstp',
      stream: null,
      nativeFps: 60,
      onEnded: () => {},
      startFrames: async (cb) => {
        h.frameCb.value = cb as (f: unknown) => void;
      },
      stop: () => {},
      applyConstraints: async (c) => {
        h.constraints.push(c);
      },
      audioTrack: opts.audio ? ({} as MediaStreamTrack) : null,
    }),
  );
  pipeline.setLadder(opts.selection ?? 1080, opts.fps ?? 'native');
  await pipeline.start();
  await advance(0);
}

// Live with an area, one picture out.
async function live(choice: AreaChoice = MIDDLE, opts: Parameters<typeof start>[0] = {}) {
  await start(opts);
  deliver('start');
  pipeline.setArea({ op: 'apply', target: choice });
  await advance(SETTLE_MS);
  deliver('live');
  await advance(20);
  h.encoders.forEach((e) => (e.encoded.length = 0));
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('VideoFrame', FakeFrame);
  vi.stubGlobal('OffscreenCanvas', FakeCanvas);
  h.encoders.length = 0;
  h.constraints.length = 0;
  h.keyframes.length = 0;
  h.wts.length = 0;
  h.configureGate.value = null;
  h.audioStarts.value = 0;
  h.keyOutcome.value = 'sent';
  made.length = 0;
  needed = 0;
  stats = [];
});

afterEach(async () => {
  await pipeline.stop();
  // Every captured frame is released, or the browser's capture pool drains.
  expect(made.filter((f) => !f.closed)).toEqual([]);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('before the first Go live', () => {
  it('encodes nothing and sends no sound', async () => {
    await start({ audio: true });
    for (let i = 0; i < 30; i++) {
      deliver('setup');
      await advance(100);
    }
    expect(h.encoders).toHaveLength(0);
    expect(h.audioStarts.value).toBe(0);
    expect(stats.at(-1)!.areaUsed).toBe(false);
  });

  it('goes live on a still screen with one keyframe of the area, and sound', async () => {
    await start({ audio: true });
    deliver('setup');
    await advance(60_000);
    pipeline.setArea({ op: 'apply', target: MIDDLE });
    expect(h.audioStarts.value).toBe(1);
    await advance(SETTLE_MS + STILL_MS - 1);
    expect(sent()).toEqual([]);
    await advance(2000);
    expect(sent()).toEqual([{ shot: 'setup', shows: { x: 1280, y: 0, width: 2560, height: 1440 }, key: true }]);
    expect(stats.at(-1)!.areaUsed).toBe(true);
  });

  it('cannot be cancelled into sending: there is nothing to go back to', async () => {
    await start();
    deliver('setup');
    pipeline.setArea({ op: 'cancel' });
    deliver('setup');
    await advance(5000);
    expect(h.encoders).toHaveLength(0);
    expect(needed).toBe(1);
  });
});

describe('the area and the quality setting (D3)', () => {
  it('sends 2560x1440 of 5120x1440 under 1080p as 1920x1080, from unscaled pixels', async () => {
    await live();
    expect(h.encoders[0].config).toMatchObject({ width: 1920, height: 1080 });
    for (const c of h.constraints) expect((c.width as ConstrainULongRange).max).toBeGreaterThan(5120);
  });

  it('runs the auto ladder on the area, not on the screen', async () => {
    await live(SMALL, { selection: 'auto' });
    expect(h.encoders.at(-1)!.config).toMatchObject({ width: 1280, height: 720 });
  });

  it('keeps the encoder for a move and replaces it for a new size', async () => {
    await live();
    pipeline.setArea({ op: 'hold' });
    pipeline.setArea({ op: 'apply', target: RIGHT });
    await advance(SETTLE_MS + STILL_MS);
    expect(h.encoders).toHaveLength(1);
    expect(sent()).toEqual([{ shot: 'live', shows: { x: 2560, y: 0, width: 2560, height: 1440 }, key: true }]);

    pipeline.setArea({ op: 'hold' });
    pipeline.setArea({ op: 'apply', target: SMALL });
    await advance(SETTLE_MS + STILL_MS);
    expect(h.encoders).toHaveLength(2);
    expect(h.encoders[0].disposed).toBe(true);
    expect(h.encoders[1].config).toMatchObject({ width: 1280, height: 720 });
  });
});

describe('while the editor is open (D5)', () => {
  it('encodes nothing, however long it takes', async () => {
    await live();
    pipeline.setArea({ op: 'hold' });
    for (let i = 0; i < 100; i++) {
      deliver('editor');
      await advance(50);
    }
    expect(sent()).toEqual([]);
  });

  it('does not send a frame from before the close that arrives after it', async () => {
    await live();
    pipeline.setArea({ op: 'hold' });
    pipeline.setArea({ op: 'apply', target: RIGHT });
    await advance(30);
    deliver('editor');
    await advance(SETTLE_MS);
    deliver('after');
    await advance(100);
    expect(sent().map((s) => s.shot)).toEqual(['after']);
    expect(sent()[0].key).toBe(true);
  });

  it('does not send the frame an encoder was being set up with', async () => {
    let open!: () => void;
    h.configureGate.value = new Promise((r) => (open = r));
    await start();
    deliver('setup');
    pipeline.setArea({ op: 'apply', target: MIDDLE });
    await advance(SETTLE_MS);
    deliver('first'); // the encoder is being configured with it
    pipeline.setArea({ op: 'hold' });
    open();
    await advance(1000);
    expect(sent()).toEqual([]);
    pipeline.setArea({ op: 'cancel' });
    deliver('late');
    await advance(SETTLE_MS + STILL_MS);
    expect(sent()).toEqual([{ shot: 'late', shows: expect.anything(), key: true }]);
  });

  it.each(['native', 30] as const)('sends one keyframe stamped now on a still screen (%s fps)', async (fps) => {
    for (const command of [{ op: 'cancel' } as const, { op: 'apply', target: RIGHT } as const]) {
      await live(MIDDLE, { fps });
      pipeline.setArea({ op: 'hold' });
      await advance(120_000);
      pipeline.setArea(command);
      await advance(SETTLE_MS + STILL_MS);
      const at = Math.round(now() * 1000);
      await advance(3000);
      expect(sent()).toHaveLength(1);
      expect(sent()[0].key).toBe(true);
      expect(h.encoders.at(-1)!.encoded[0].frame.timestamp).toBe(at);
      await pipeline.stop();
      h.encoders.length = 0;
    }
  });
});

describe('when the source changes (D4)', () => {
  const HD = { width: 1920, height: 1080 };

  it('holds on another shape and asks for an area, sending none of it', async () => {
    await live();
    deliver('other', HD);
    deliver('other', HD);
    await advance(2000);
    expect(sent()).toEqual([]);
    expect(needed).toBe(1);
  });

  it('stays held on Cancel when the old area no longer fits', async () => {
    await live();
    pipeline.setArea({ op: 'hold' });
    deliver('other', HD);
    pipeline.setArea({ op: 'cancel' });
    await advance(5000);
    deliver('other', HD);
    expect(sent()).toEqual([]);
    expect(needed).toBe(1);
  });

  it('refuses an area drawn on a source that changed meanwhile', async () => {
    await live();
    pipeline.setArea({ op: 'hold' });
    deliver('other', HD);
    pipeline.setArea({ op: 'apply', target: RIGHT });
    await advance(5000);
    expect(sent()).toEqual([]);
    expect(needed).toBe(1);
  });

  it('keeps the area at another resolution of the same shape', async () => {
    await live();
    deliver('smaller', { width: 2560, height: 720 });
    await advance(100);
    expect(needed).toBe(0);
    expect(sent()[0].shows).toEqual({ x: 640, y: 0, width: 1280, height: 720 });
  });

  it('shares the whole screen only when told to', async () => {
    await live();
    deliver('other', HD);
    pipeline.setArea({ op: 'apply', target: 'whole' });
    await advance(SETTLE_MS + STILL_MS);
    expect(sent().map((s) => s.shows)).toEqual([{ x: 0, y: 0, ...HD }]);
    await advance(1000);
    expect(stats.at(-1)!.areaUsed).toBe(false);
  });
});

describe('until the new picture has reached the relay', () => {
  it('sends it again when its keyframe was lost', async () => {
    await live();
    pipeline.setArea({ op: 'hold' });
    pipeline.setArea({ op: 'apply', target: RIGHT });
    h.keyOutcome.value = 'failed';
    await advance(SETTLE_MS + STILL_MS);
    h.keyOutcome.value = 'sent';
    await advance(2000);
    const keys = sent().filter((s) => s.key);
    expect(keys).toHaveLength(2);
    expect(keys[1].shows.x).toBe(2560);
  });

  it('sends it again on a new relay session', async () => {
    await live();
    expect(sent()).toEqual([]);
    h.wts[0].die();
    await advance(5000);
    expect(h.wts).toHaveLength(2);
    expect(sent()).toEqual([{ shot: 'live', shows: expect.anything(), key: true }]);
  });
});

describe('a broadcast without an area', () => {
  it('encodes the very frame it was given, under the quality setting’s capture size', async () => {
    await start({ area: false, selection: 1080 });
    const f = deliver('plain', { width: 1920, height: 1080 });
    await advance(0);
    expect(h.encoders[0].encoded[0].frame).toBe(f);
    expect(h.constraints[0]).toEqual({ width: { max: 1920 } });
    pipeline.setArea({ op: 'hold' });
    const g = deliver('plain', { width: 1920, height: 1080 });
    expect(h.encoders[0].encoded[1].frame).toBe(g);
  });
});

it('cuts without a copy only when the config asks for it', async () => {
  const spy = vi.spyOn(FramePreprocessor.prototype, 'process');
  await live();
  expect((spy.mock.contexts.at(-1) as any).areaCrop).toBe('copy');
  await pipeline.stop();
  spy.mockClear();
  await live(MIDDLE, { crop: 'direct' });
  expect((spy.mock.contexts.at(-1) as any).areaCrop).toBe('direct');
  spy.mockRestore();
});
