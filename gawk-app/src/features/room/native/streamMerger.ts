// Several streams in the iPhone's native fullscreen player, which shows one
// video: they are drawn into one picture, encoded again as H.264 and handed
// to the muxer and presenter a single stream uses (docs/27 "Rooms").
//
// A tap must find the video already loaded, so the picture is kept going at a
// frame a second before it, and runs at full rate only while the player
// is up. It is drawn on the main thread, as `#/debug/merge` measured it.

import { ENTRY_SEEK_SLACK_S, liveEdgePolicy, liveEdgeSeekTarget } from '../../../lib/liveEdge';
import { log } from '../../../lib/logger';
import { Fmp4Muxer } from '../../../transport/fmp4-muxer';
import { getMediaSourceCtor, MsePresenter, probeMsePresentation } from '../../viewer/msePresentation';
import { aspectChanged, DEFAULT_ASPECT, fitLayout, type Rect } from '../fitLayout';

export const MERGED_WIDTH = 1920;
export const MERGED_HEIGHT = 1080;
const BITRATE = 8_000_000;
export const ACTIVE_FPS = 30;
export const IDLE_FPS = 1;
// Until the video has loaded, so a tap soon after joining finds it ready.
const PRIME_FPS = 5;
const KEYFRAME_MS = 1000;
// More frames than this inside the encoder: skip one rather than queue it.
const MAX_IN_ENCODER = 6;
// An encoder that answers nothing for this long is given up on.
const ENCODER_STALL_MS = 3000;
// When the playhead is brought to the live edge after the player opens: by
// then the full-rate frames have replaced the idle picture's thin end.
const SETTLE_MS = 700;
const GAP = 4;
const CODECS = ['avc1.640028', 'avc1.4D4028', 'avc1.42E028'];
// Level 4.0 ends at 1080p30; 4.2 carries 1080p60.
const CODECS_60 = ['avc1.64002A', 'avc1.4D402A', 'avc1.42E02A'];

export async function h264EncoderConfig(o: {
  width: number;
  height: number;
  bitrate: number;
  framerate: number;
}): Promise<VideoEncoderConfig> {
  for (const codec of o.framerate > 30 ? CODECS_60 : CODECS) {
    const config: VideoEncoderConfig = { codec, ...o, latencyMode: 'realtime' };
    try {
      if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
    } catch {
      // try the next profile
    }
  }
  throw new Error('no H.264 encoder here');
}

export function chunkBytes(chunk: EncodedVideoChunk): Uint8Array {
  const out = new Uint8Array(chunk.byteLength);
  chunk.copyTo(out);
  return out;
}

export function descriptionBytes(d: AllowSharedBufferSource): Uint8Array {
  return ArrayBuffer.isView(d)
    ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice()
    : new Uint8Array(d as ArrayBuffer).slice();
}

export function mergeSupported(): boolean {
  return (
    typeof VideoEncoder !== 'undefined' &&
    typeof VideoFrame !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' &&
    getMediaSourceCtor() !== null &&
    probeMsePresentation(CODECS[0]).supported
  );
}

export interface MergeSource {
  id: string;
  label: string;
  // The person's own screen: a local <video>, not frames from a worker.
  video?: HTMLVideoElement | null;
}

export class StreamMerger {
  private readonly video: HTMLVideoElement;
  private readonly onFail: () => void;
  private readonly muxer = new Fmp4Muxer();
  private readonly presenter = new MsePresenter();
  private readonly canvas = new OffscreenCanvas(MERGED_WIDTH, MERGED_HEIGHT);
  private readonly ctx = this.canvas.getContext('2d', { alpha: false });
  private readonly frames = new Map<string, VideoFrame>();
  private readonly aspects = new Map<string, number>();
  // When each picture inside the encoder was drawn, by its timestamp.
  private drawnAt = new Map<number, number>();
  private sources: MergeSource[] = [];
  private rects: Rect[] | null = null;

  private encoder: VideoEncoder | null = null;
  private config: VideoEncoderConfig | null = null;
  private extradata: Uint8Array | null = null;
  private inEncoder = 0;
  private lastOutputMs = 0;
  private lastKeyMs = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private active = false;
  private activeAtMs = 0;
  private settled = false;
  // The muxer gives a frame out when the next one arrives; this is when the
  // one it holds was drawn.
  private heldDrawnMs: number | null = null;
  // Media time 0 on this page's clock.
  private mediaZeroMs: number | null = null;

  constructor(video: HTMLVideoElement, onFail: () => void) {
    this.video = video;
    this.onFail = onFail;
    this.presenter.attach(video);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisibility);
    void this.open();
  }

  setSources(sources: MergeSource[]): void {
    this.sources = sources;
    const ids = new Set(sources.map((s) => s.id));
    for (const [id, frame] of this.frames) {
      if (ids.has(id)) continue;
      frame.close();
      this.frames.delete(id);
    }
    this.rects = null;
  }

  // Takes the frame over.
  setFrame(id: string, frame: VideoFrame): void {
    if (this.disposed || !this.sources.some((s) => s.id === id)) {
      frame.close();
      return;
    }
    this.frames.get(id)?.close();
    this.frames.set(id, frame);
    this.noteShape(id, frame.displayWidth, frame.displayHeight);
  }

  // The native player opened or closed.
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    this.activeAtMs = performance.now();
    this.settled = false;
    this.schedule(0);
  }

  // How far the player's picture is behind the page, once it plays.
  lagMs(): number | null {
    if (!this.settled || this.mediaZeroMs === null || this.video.paused) return null;
    return performance.now() - (this.mediaZeroMs + this.video.currentTime * 1000);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibility);
    this.closeEncoder();
    for (const frame of this.frames.values()) frame.close();
    this.frames.clear();
    this.presenter.dispose();
  }

  private noteShape(id: string, width: number, height: number): void {
    if (!(width > 0 && height > 0)) return;
    if (!aspectChanged(this.aspects.get(id), width / height)) return;
    this.aspects.set(id, width / height);
    this.rects = null;
  }

  // iOS takes the encoder away from a page in the background.
  private readonly onVisibility = () => {
    if (document.visibilityState === 'hidden') this.closeEncoder();
    else void this.open();
  };

  private async open(): Promise<void> {
    try {
      this.config ??= await h264EncoderConfig({
        width: MERGED_WIDTH,
        height: MERGED_HEIGHT,
        bitrate: BITRATE,
        framerate: ACTIVE_FPS,
      });
      if (this.disposed || this.encoder || document.visibilityState === 'hidden') return;
      const drawnAt = new Map<number, number>();
      const encoder: VideoEncoder = new VideoEncoder({
        output: (chunk, meta) => {
          if (this.encoder !== encoder) return;
          this.inEncoder--;
          this.lastOutputMs = performance.now();
          if (meta?.decoderConfig?.description) this.extradata = descriptionBytes(meta.decoderConfig.description);
          const at = drawnAt.get(chunk.timestamp) ?? null;
          drawnAt.delete(chunk.timestamp);
          this.mux(chunk, at);
        },
        error: (e) => {
          if (this.encoder === encoder) this.fail(e);
        },
      });
      encoder.configure(this.config);
      this.encoder = encoder;
      this.drawnAt = drawnAt;
      this.inEncoder = 0;
      this.lastKeyMs = -Infinity;
      this.schedule(0);
    } catch (e) {
      this.fail(e);
    }
  }

  private closeEncoder(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const encoder = this.encoder;
    this.encoder = null;
    if (encoder && encoder.state !== 'closed') encoder.close();
  }

  private fail(e: unknown): void {
    if (this.disposed) return;
    log.warn('Merged fullscreen picture failed; fullscreen keeps to the page:', e);
    this.dispose();
    this.onFail();
  }

  private mux(chunk: EncodedVideoChunk, drawnMs: number | null): void {
    const keyframe = chunk.type === 'key';
    const segments = this.muxer.push({
      keyframe,
      timestampUs: BigInt(chunk.timestamp),
      data: chunkBytes(chunk),
      config: keyframe && this.extradata ? { codec: this.config!.codec, extradata: this.extradata } : null,
    });
    for (const seg of segments) {
      if (seg.kind === 'media' && this.heldDrawnMs !== null) this.mediaZeroMs = this.heldDrawnMs - seg.timeS * 1000;
      this.presenter.pushSegment(seg);
    }
    this.heldDrawnMs = drawnMs;
  }

  private schedule(delayMs: number): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.disposed || !this.encoder) return;
    this.timer = setTimeout(() => this.tick(), delayMs);
  }

  private tick(): void {
    const started = performance.now();
    this.timer = null;
    try {
      if (this.presenter.getStats().failed) throw new Error('the player refused the picture');
      this.settle(started);
      this.encode(started);
    } catch (e) {
      this.fail(e);
      return;
    }
    const interval = 1000 / this.fps();
    // Slots on the page's clock, so the time spent drawing isn't added.
    const now = performance.now();
    this.schedule((Math.floor(now / interval) + 1) * interval - now);
  }

  private fps(): number {
    if (this.active) return ACTIVE_FPS;
    return this.video.readyState >= HTMLMediaElement.HAVE_METADATA ? IDLE_FPS : PRIME_FPS;
  }

  private settle(now: number): void {
    if (!this.active || this.settled || now - this.activeAtMs < SETTLE_MS) return;
    const { targetLagS } = liveEdgePolicy('live');
    const to = liveEdgeSeekTarget(this.video.buffered, this.video.currentTime, targetLagS, targetLagS + ENTRY_SEEK_SLACK_S);
    if (to !== null) this.video.currentTime = to;
    this.settled = true;
  }

  private encode(now: number): void {
    const encoder = this.encoder;
    if (!encoder || !this.ctx) return;
    // Nothing to show yet.
    if (!this.sources.some((s) => this.frames.has(s.id) || (s.video && s.video.readyState >= 2))) return;
    if (this.inEncoder === 0) this.lastOutputMs = now;
    else if (now - this.lastOutputMs > ENCODER_STALL_MS) throw new Error('the encoder stopped answering');
    if (this.inEncoder > MAX_IN_ENCODER) return;
    this.draw(this.ctx);
    const timestamp = Math.round(now * 1000);
    const picture = new VideoFrame(this.canvas, { timestamp, alpha: 'discard' });
    // Before the tap every frame stands alone, so playback can start at any.
    const keyFrame = !this.active || now - this.lastKeyMs >= KEYFRAME_MS;
    try {
      encoder.encode(picture, { keyFrame });
    } finally {
      picture.close();
    }
    if (keyFrame) this.lastKeyMs = now;
    this.drawnAt.set(timestamp, now);
    this.inEncoder++;
  }

  private draw(ctx: OffscreenCanvasRenderingContext2D): void {
    for (const s of this.sources) if (s.video) this.noteShape(s.id, s.video.videoWidth, s.video.videoHeight);
    this.rects ??= fitLayout(
      this.sources.map((s) => this.aspects.get(s.id) ?? DEFAULT_ASPECT),
      MERGED_WIDTH,
      MERGED_HEIGHT,
      { gap: GAP },
    ).rects;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, MERGED_WIDTH, MERGED_HEIGHT);
    ctx.font = '600 26px system-ui, -apple-system, sans-serif';
    ctx.textBaseline = 'middle';
    this.sources.forEach((s, i) => {
      const r = this.rects?.[i];
      if (!r) return;
      const picture = s.video && s.video.readyState >= 2 ? s.video : this.frames.get(s.id);
      if (picture) ctx.drawImage(picture, r.x, r.y, r.w, r.h);
      const room = r.w - 48;
      if (!s.label || room <= 0) return;
      const w = Math.min(room, ctx.measureText(s.label).width);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.fillRect(r.x + 12, r.y + 12, w + 24, 42);
      ctx.fillStyle = '#fff';
      ctx.fillText(s.label, r.x + 24, r.y + 34, room);
    });
  }
}
