// One face session against a fake transport and a fake VideoDecoder (R89
// CM4, docs/93 D11, D22): the ticketed subscribe URL, the live-edge decode
// path, and the release of the session and the decoder on every ending.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPlayoutMode, setViewerDeliveryMode } from '../../../transport/playout';
import type { KeyframeStreamFrame } from '../../../transport/connection';
import type { ViewerTransport, ViewerTransportCallbacks } from '../../../transport/viewer-transport';
import { CLOSE_CODE_BROADCASTER_STOPPED } from '../../../transport/wire';
import { FacePipeline, faceSubscribeUrl } from './facePipeline';
import type { FacePipelineEnd } from './facePlayer';

interface FakeDecoder {
  configs: VideoDecoderConfig[];
  decoded: { type: string; timestamp: number }[];
  closed: boolean;
  fail: (e: Error) => void;
}
const decoders: FakeDecoder[] = [];
// When set, decode() reports an error instead of a frame.
let decodeBroken = false;

function installWebCodecs() {
  vi.stubGlobal(
    'VideoDecoder',
    class {
      static isConfigSupported = async (config: VideoDecoderConfig) => ({ supported: true, config });
      state = 'unconfigured';
      decodeQueueSize = 0;
      private init: { output: (f: unknown) => void; error: (e: Error) => void };
      private rec: FakeDecoder;
      constructor(init: { output: (f: unknown) => void; error: (e: Error) => void }) {
        this.init = init;
        this.rec = { configs: [], decoded: [], closed: false, fail: (e) => init.error(e) };
        decoders.push(this.rec);
      }
      configure(config: VideoDecoderConfig) {
        this.state = 'configured';
        this.rec.configs.push(config);
      }
      decode(chunk: { type: string; timestamp: number }) {
        if (decodeBroken) {
          this.init.error(new Error('decode failed'));
          return;
        }
        this.rec.decoded.push({ type: chunk.type, timestamp: chunk.timestamp });
        this.init.output({ timestamp: chunk.timestamp, displayWidth: 1280, displayHeight: 720, close: vi.fn() });
      }
      async flush() {}
      close() {
        this.state = 'closed';
        this.rec.closed = true;
      }
    },
  );
  vi.stubGlobal(
    'EncodedVideoChunk',
    class {
      type: string;
      timestamp: number;
      constructor(init: { type: string; timestamp: number }) {
        this.type = init.type;
        this.timestamp = init.timestamp;
      }
    },
  );
}

class FakeTransport implements ViewerTransport {
  readonly kind = 'in-process' as const;
  url: string;
  cb: ViewerTransportCallbacks | null = null;
  closed = 0;
  stripes: number[] = [];
  fail: Error | null = null;
  constructor(url: string) {
    this.url = url;
  }
  async connect(cb: ViewerTransportCallbacks) {
    if (this.fail) throw this.fail;
    this.cb = cb;
  }
  sampleConnectionStats() {
    return null;
  }
  sampleTimeSync() {
    return null;
  }
  setStripe(n: number) {
    this.stripes.push(n);
  }
  close() {
    this.closed++;
  }
}

function keyframe(frameId: number, timestampUs: bigint): KeyframeStreamFrame {
  return {
    frameId,
    timestampUs,
    config: { codec: 'vp8', extradata: new Uint8Array(0) },
    data: new Uint8Array([1, 2, 3]),
    streamBytes: 3,
  } as KeyframeStreamFrame;
}

function pipeline(prepare?: (t: FakeTransport) => void) {
  const frames: VideoFrame[] = [];
  const ends: FacePipelineEnd[] = [];
  let transport!: FakeTransport;
  const p = new FacePipeline(
    faceSubscribeUrl('https://relay.test:4433', 'CAM001', 'abcd'),
    { certHashHex: 'ab' },
    { onFrame: (f) => frames.push(f), onEnded: (e) => ends.push(e) },
    (url) => {
      transport = new FakeTransport(url);
      prepare?.(transport);
      return transport;
    },
  );
  return { p, frames, ends, transport: () => transport };
}

const settle = () => vi.advanceTimersByTimeAsync(20);

beforeEach(() => {
  vi.useFakeTimers();
  decoders.length = 0;
  decodeBroken = false;
  installWebCodecs();
});

afterEach(() => {
  setPlayoutMode('off');
  setViewerDeliveryMode('live');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('faceSubscribeUrl', () => {
  it('is /subscribe/<id>?camera=<ticket>, with no reliable delivery and no buffer', () => {
    const url = new URL(faceSubscribeUrl('https://relay.test:4433', 'CAM001', 'abcd'));
    expect(url.pathname).toBe('/subscribe/CAM001');
    expect(url.searchParams.get('camera')).toBe('abcd');
    expect(url.searchParams.has('delivery')).toBe(false);
    expect(url.searchParams.has('buffer')).toBe(false);
    expect(url.searchParams.has('owner')).toBe(false); // no stripe owner token: a face never stripes
  });
});

describe('FacePipeline', () => {
  it('decodes the primed keyframe at once with one decoder, and hands over the frame', async () => {
    const { p, frames, transport } = pipeline();
    await p.start();
    expect(transport().url).toContain('/subscribe/CAM001?camera=abcd');
    transport().cb!.onKeyframe(keyframe(0, 1_000n));
    await settle();
    expect(decoders).toHaveLength(1);
    expect(decoders[0].configs.map((c) => c.codec)).toEqual(['vp8']);
    expect(decoders[0].decoded).toEqual([{ type: 'key', timestamp: 1000 }]);
    expect(frames).toHaveLength(1);
    await p.stop();
  });

  it('plays at the live edge whatever the page playback settings are (docs/93 D11)', async () => {
    // The room's preset turned on adaptive playout and Resilient delivery for
    // its streams: a stream's reorder buffer would now hold a frame for the
    // playout offset. A face releases it at once.
    setViewerDeliveryMode('resilient');
    setPlayoutMode('adaptive');
    const { p, frames, transport } = pipeline();
    await p.start();
    transport().cb!.onKeyframe(keyframe(0, 1_000n));
    await vi.advanceTimersByTimeAsync(0);
    expect(decoders[0].decoded).toHaveLength(1);
    expect(frames).toHaveLength(1);
    await p.stop();
  });

  it('never asks the transport to stripe', async () => {
    const { p, transport } = pipeline();
    await p.start();
    transport().cb!.onRelayCapabilities?.({ flags: 0xff, parityLevel: 1 } as never);
    transport().cb!.onKeyframe(keyframe(0, 1_000n));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(transport().stripes).toEqual([]);
    await p.stop();
  });

  it('stop closes the session and the decoder, and reports one ending', async () => {
    const { p, ends, frames, transport } = pipeline();
    await p.start();
    transport().cb!.onKeyframe(keyframe(0, 1_000n));
    await settle();
    await p.stop();
    await p.stop();
    await settle();
    expect(transport().closed).toBe(1);
    expect(decoders[0].closed).toBe(true);
    expect(ends).toEqual([{ closeCode: null, fatal: false }]);
    expect(vi.getTimerCount()).toBe(0);
    // Nothing that arrives afterwards is decoded.
    transport().cb!.onKeyframe(keyframe(5, 9_000n));
    await settle();
    expect(frames).toHaveLength(1);
  });

  it('a relay close is reported with its code, with everything released', async () => {
    const { p, ends, transport } = pipeline();
    await p.start();
    transport().cb!.onClosed({ closeCode: CLOSE_CODE_BROADCASTER_STOPPED, message: 'stopped' });
    await settle();
    expect(ends).toEqual([{ closeCode: CLOSE_CODE_BROADCASTER_STOPPED, fatal: false }]);
    expect(transport().closed).toBe(1);
    expect(decoders[0].closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a session that never connects rejects start() and releases the decoder it built', async () => {
    const { p, ends, transport } = pipeline((t) => {
      t.fail = new Error('refused');
    });
    await expect(p.start()).rejects.toThrow('refused');
    await settle();
    expect(transport().closed).toBe(1);
    expect(decoders[0].closed).toBe(true);
    expect(ends).toEqual([]); // the rejection is the caller's signal
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a decode error retries once in software, then ends as not playable', async () => {
    const { p, ends, transport } = pipeline();
    await p.start();
    decodeBroken = true;
    transport().cb!.onKeyframe(keyframe(0, 1_000n));
    await settle();
    expect(decoders).toHaveLength(2); // the hardware one was replaced
    expect(decoders[0].closed).toBe(true);
    expect(ends).toEqual([]);
    transport().cb!.onKeyframe(keyframe(30, 2_000_000n));
    await settle();
    expect(decoders[1].configs[0]).toMatchObject({ hardwareAcceleration: 'prefer-software' });
    expect(ends).toEqual([{ closeCode: null, fatal: true }]);
    expect(decoders[1].closed).toBe(true);
    expect(transport().closed).toBe(1);
  });
});
