// The pipeline #/debug/merge measures: several decoded streams drawn into one
// 2D canvas, encoded again as H.264, and handed to the production muxer and
// presenter behind iPhone native fullscreen. The sources are made on the
// device, so the page needs no relay and no streams.

import { Fmp4Muxer } from '../../transport/fmp4-muxer';
import { MsePresenter } from '../viewer/msePresentation';

export const FPS = 30;
const CLIP_FRAMES = 60;
const CODECS = ['avc1.640028', 'avc1.4D4028', 'avc1.42E028'];
// Each source's colour: the page reads them back from the merged picture.
const COLOURS = ['#d02020', '#20a020', '#2040d0', '#c0a020'];

export interface MergeOptions {
  sources: number;
  width: number;
  height: number;
  bitrate: number;
}

interface Clip {
  config: VideoDecoderConfig;
  chunks: { key: boolean; data: Uint8Array }[];
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

// 1: the whole picture; 2: side by side; 3 and 4: two by two. Each 16:9.
export function mergeBoxes(n: number, width: number, height: number): Box[] {
  if (n <= 1) return [{ x: 0, y: 0, w: width, h: height }];
  const w = width / 2;
  const h = height / 2;
  const y0 = n === 2 ? (height - h) / 2 : 0;
  return Array.from({ length: n }, (_, i) => ({ x: (i % 2) * w, y: y0 + Math.floor(i / 2) * h, w, h }));
}

async function encoderConfig(o: { width: number; height: number; bitrate: number }): Promise<VideoEncoderConfig> {
  for (const codec of CODECS) {
    const config: VideoEncoderConfig = { codec, width: o.width, height: o.height, bitrate: o.bitrate, framerate: FPS, latencyMode: 'realtime' };
    try {
      if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
    } catch {
      // try the next profile
    }
  }
  throw new Error('no H.264 encoder here');
}

function bytes(chunk: EncodedVideoChunk): Uint8Array {
  const out = new Uint8Array(chunk.byteLength);
  chunk.copyTo(out);
  return out;
}

function describe(d: AllowSharedBufferSource): Uint8Array {
  return ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice() : new Uint8Array(d as ArrayBuffer).slice();
}

// Two seconds of 720p in one colour with a sweeping bar and some texture.
async function makeClip(index: number): Promise<Clip> {
  const width = 1280;
  const height = 720;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false })!;
  const chunks: Clip['chunks'] = [];
  let config: VideoDecoderConfig | null = null;
  let failed: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig) config = { ...meta.decoderConfig, optimizeForLatency: true };
      chunks.push({ key: chunk.type === 'key', data: bytes(chunk) });
    },
    error: (e) => (failed = e),
  });
  encoder.configure(await encoderConfig({ width, height, bitrate: 6_000_000 }));
  for (let i = 0; i < CLIP_FRAMES; i++) {
    ctx.fillStyle = COLOURS[index];
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#fff';
    ctx.fillRect((i / CLIP_FRAMES) * width, 0, 24, height);
    for (let k = 0; k < 200; k++) ctx.fillRect((k * 97 + i * 11) % width, 40 + ((k * 53) % 120), 6, 6);
    ctx.font = '120px sans-serif';
    ctx.fillText(`${index + 1}`, 60, 660);
    const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / FPS), alpha: 'discard' });
    encoder.encode(frame, { keyFrame: i === 0 });
    frame.close();
  }
  await encoder.flush();
  encoder.close();
  if (failed) throw failed;
  if (!config || chunks.length === 0) throw new Error('the clip encoder gave nothing');
  return { config, chunks };
}

function quantile(values: number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] * 10) / 10;
}

export interface MergeStats {
  seconds: number;
  codec: string | null;
  mergedFps: number;
  presentedFps: number;
  decodedFps: number[];
  mergeMsP50: number | null;
  mergeMsP95: number | null;
  encodeMsP50: number | null;
  encodeMsP95: number | null;
  skippedEncoderBusy: number;
  // How late the page's own clock ran: large means the page was throttled.
  worstTickGapMs: number;
  // From drawing a merged frame to the video showing it.
  addedDelayMsP50: number | null;
  mbps: number;
  // Each source's colour, as found in the video's own picture.
  picture: string[];
  mediaTimeS: number;
  paused: boolean;
  presenterFailed: boolean;
  appendError: string | null;
  muxErrors: number;
  error: string | null;
}

export class MergeProbe {
  private readonly video: HTMLVideoElement;
  private readonly o: MergeOptions;
  private readonly muxer = new Fmp4Muxer();
  private readonly presenter = new MsePresenter();
  private decoders: VideoDecoder[] = [];
  private latest: (VideoFrame | null)[] = [];
  private encoder: VideoEncoder | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private codec: string | null = null;
  private error: string | null = null;

  // The current window; reset() starts a new one.
  private since = performance.now();
  private decoded: number[] = [];
  private encoded = 0;
  private encodedBytes = 0;
  private presented = 0;
  private skipped = 0;
  private worstGap = 0;
  private mergeMs: number[] = [];
  private encodeMs: number[] = [];
  private delays: number[] = [];
  // Media time 0 on the page's clock, from the first segment.
  private mediaZeroMs: number | null = null;

  constructor(video: HTMLVideoElement, o: MergeOptions) {
    this.video = video;
    this.o = o;
  }

  async start(): Promise<void> {
    const clips: Clip[] = [];
    for (let i = 0; i < this.o.sources; i++) clips.push(await makeClip(i));
    if (this.stopped) return;
    const fail = (what: string) => (e: Error) => (this.error ??= `${what}: ${e.message}`);
    this.latest = clips.map(() => null);
    this.decoded = clips.map(() => 0);
    this.decoders = clips.map((clip, i) => {
      const d = new VideoDecoder({
        output: (frame) => {
          this.latest[i]?.close();
          this.latest[i] = frame;
          this.decoded[i]++;
        },
        error: fail(`decoder ${i + 1}`),
      });
      d.configure(clip.config);
      return d;
    });

    const config = await encoderConfig(this.o);
    if (this.stopped) return;
    this.codec = config.codec;
    const started = new Map<number, number>();
    let extradata: Uint8Array | null = null;
    this.encoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (meta?.decoderConfig?.description) extradata = describe(meta.decoderConfig.description);
        const at = started.get(chunk.timestamp);
        started.delete(chunk.timestamp);
        if (at !== undefined) this.encodeMs.push(performance.now() - at);
        const data = bytes(chunk);
        this.encoded++;
        this.encodedBytes += data.length;
        const key = chunk.type === 'key';
        const segments = this.muxer.push({
          keyframe: key,
          timestampUs: BigInt(chunk.timestamp),
          data,
          config: key && extradata ? { codec: config.codec, extradata } : null,
        });
        for (const seg of segments) {
          // The muxer holds one frame back, so the first segment is the first
          // frame, drawn at timestamp 0.
          if (seg.kind === 'media' && this.mediaZeroMs === null) this.mediaZeroMs = zero - seg.timeS * 1000;
          this.presenter.pushSegment(seg);
        }
      },
      error: fail('encoder'),
    });
    this.encoder.configure(config);
    this.presenter.attach(this.video);
    this.watchPresented();

    const canvas = new OffscreenCanvas(this.o.width, this.o.height);
    const ctx = canvas.getContext('2d', { alpha: false })!;
    const boxes = mergeBoxes(this.o.sources, this.o.width, this.o.height);
    const zero = performance.now();
    let lastTick = zero;
    let fed = 0;
    let lastSlot = -1;
    let lastKey = -Infinity;
    this.reset();
    const tick = () => {
      const now = performance.now();
      this.worstGap = Math.max(this.worstGap, now - lastTick);
      lastTick = now;
      const slot = Math.floor(((now - zero) * FPS) / 1000);
      if (slot === lastSlot || this.error) return;
      lastSlot = slot;
      // Every source frame is decoded, late ticks included, as a stream's is.
      for (; fed <= slot; fed++) {
        clips.forEach((clip, i) => {
          const c = clip.chunks[fed % clip.chunks.length];
          if (this.decoders[i].state !== 'configured') return;
          this.decoders[i].decode(
            new EncodedVideoChunk({ type: c.key ? 'key' : 'delta', timestamp: Math.round((fed * 1e6) / FPS), data: c.data }),
          );
        });
      }
      const encoder = this.encoder;
      if (!encoder || encoder.state !== 'configured') return;
      if (encoder.encodeQueueSize > 2) {
        this.skipped++;
        return;
      }
      const t0 = performance.now();
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      this.latest.forEach((frame, i) => {
        if (frame) ctx.drawImage(frame, boxes[i].x, boxes[i].y, boxes[i].w, boxes[i].h);
      });
      const timestamp = Math.round((now - zero) * 1000);
      const merged = new VideoFrame(canvas, { timestamp, alpha: 'discard' });
      started.set(timestamp, t0);
      const keyFrame = now - lastKey >= 1000;
      if (keyFrame) lastKey = now;
      encoder.encode(merged, { keyFrame });
      merged.close();
      this.mergeMs.push(performance.now() - t0);
    };
    this.timer = setInterval(tick, 4);
  }

  private watchPresented(): void {
    const v = this.video;
    if (typeof v.requestVideoFrameCallback !== 'function') return;
    const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
      if (this.stopped) return;
      this.presented++;
      if (this.mediaZeroMs !== null) this.delays.push(performance.now() - (this.mediaZeroMs + meta.mediaTime * 1000));
      v.requestVideoFrameCallback(onFrame);
    };
    v.requestVideoFrameCallback(onFrame);
  }

  // The colour in the middle of each source's box, read from the <video>.
  private picture(): string[] {
    const v = this.video;
    if (v.readyState < 2) return [];
    const boxes = mergeBoxes(this.o.sources, 160, 90);
    const canvas = new OffscreenCanvas(160, 90);
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true })!;
    ctx.drawImage(v, 0, 0, 160, 90);
    return boxes.map((b, i) => {
      const [r, g, bl] = ctx.getImageData(Math.round(b.x + b.w / 2), Math.round(b.y + b.h * 0.7), 1, 1).data;
      const want = [1, 3, 5].map((at) => parseInt(COLOURS[i].slice(at, at + 2), 16));
      const off = Math.max(Math.abs(r - want[0]), Math.abs(g - want[1]), Math.abs(bl - want[2]));
      return `${i + 1}: ${off < 60 || Math.min(r, g, bl) > 180 ? 'ok' : 'WRONG'} (${r},${g},${bl})`;
    });
  }

  reset(): void {
    this.since = performance.now();
    this.decoded = this.decoded.map(() => 0);
    this.encoded = this.encodedBytes = this.presented = this.skipped = this.worstGap = 0;
    this.mergeMs = [];
    this.encodeMs = [];
    this.delays = [];
  }

  stats(): MergeStats {
    const seconds = Math.max(0.001, (performance.now() - this.since) / 1000);
    const rate = (n: number) => Math.round((n / seconds) * 10) / 10;
    const p = this.presenter.getStats();
    return {
      seconds: Math.round(seconds),
      codec: this.codec,
      mergedFps: rate(this.encoded),
      presentedFps: rate(this.presented),
      decodedFps: this.decoded.map(rate),
      mergeMsP50: quantile(this.mergeMs, 0.5),
      mergeMsP95: quantile(this.mergeMs, 0.95),
      encodeMsP50: quantile(this.encodeMs, 0.5),
      encodeMsP95: quantile(this.encodeMs, 0.95),
      skippedEncoderBusy: this.skipped,
      worstTickGapMs: Math.round(this.worstGap),
      addedDelayMsP50: quantile(this.delays, 0.5),
      mbps: Math.round((this.encodedBytes * 8) / seconds / 1e5) / 10,
      picture: this.picture(),
      mediaTimeS: Math.round(this.video.currentTime * 10) / 10,
      paused: this.video.paused,
      presenterFailed: p.failed,
      appendError: p.lastError,
      muxErrors: this.muxer.getStats().errors,
      error: this.error,
    };
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    for (const codec of [...this.decoders, this.encoder]) if (codec && codec.state !== 'closed') codec.close();
    for (const f of this.latest) f?.close();
    this.latest = [];
    this.presenter.dispose();
  }
}
