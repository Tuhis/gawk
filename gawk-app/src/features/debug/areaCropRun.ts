// Runs the checks of #/debug/area-crop (docs/105 PA0) through the code a
// broadcast uses: FramePreprocessor, the Encoder and its codec negotiation.
import type { PixelRect, Size } from '../../media/area';
import {
  BARS,
  findInside,
  measureLeak,
  NO_LEAK,
  OUTSIDE,
  percentile,
  placements,
  verdictOf,
  worse,
  type CropResult,
  type Leak,
  type Pixels,
  type Verdict,
} from '../../media/areaCropCheck';
import { Encoder, probeHardwareSupport, type EncodedFrame, type EncoderConfigured } from '../../media/encoder';
import { computeBitrate } from '../../media/ladder';
import { FramePreprocessor, type AreaCrop } from '../../media/preprocess';
import { DEFAULT_CAPTURE_CONFIG, type CaptureConfig } from '../../media/types';

const PICTURES = 8; // per place

// Frames as they arrive, to one listener at a time; without one they are closed.
export class FrameFeed {
  private listener: ((frame: VideoFrame) => void) | null = null;
  readonly signal: AbortSignal;

  constructor(signal: AbortSignal) {
    this.signal = signal;
  }

  push(frame: VideoFrame): void {
    if (this.listener) this.listener(frame);
    else frame.close();
  }

  // Hands every frame to `take`, which must close it, until it returns true.
  async each(what: string, take: (frame: VideoFrame) => boolean, quietMs = 5000): Promise<void> {
    this.signal.throwIfAborted();
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let onAbort = () => {};
    try {
      await new Promise<void>((resolve, reject) => {
        const wait = () => {
          clearTimeout(quiet);
          quiet = setTimeout(() => reject(new Error(`no pictures arrived (${what})`)), quietMs);
        };
        onAbort = () => reject(new Error('stopped'));
        this.signal.addEventListener('abort', onAbort);
        wait();
        this.listener = (frame) => {
          wait();
          try {
            if (take(frame)) resolve();
          } catch (e) {
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        };
      });
    } finally {
      this.listener = null;
      clearTimeout(quiet);
      this.signal.removeEventListener('abort', onAbort);
    }
  }
}

// ---- The test picture ------------------------------------------------------

export function pictureInside(width: number, height: number): PixelRect {
  const x = Math.ceil((width * 0.06) / 2) * 2;
  const y = Math.ceil((height * 0.06) / 2) * 2;
  return { x, y, width: width - 2 * x - (width % 2), height: height - 2 * y - (height % 2) };
}

export function drawPicture(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
  step: number,
): void {
  const { x, y, width: w, height: h } = pictureInside(width, height);
  ctx.fillStyle = OUTSIDE;
  ctx.fillRect(0, 0, width, height);
  const bar = 64;
  const shift = (step * 8) % (2 * bar);
  for (let i = -2; i * bar < w; i++) {
    const from = Math.max(0, i * bar + shift);
    const to = Math.min(w, (i + 1) * bar + shift);
    if (to <= from) continue;
    ctx.fillStyle = BARS[Math.abs(i) % 2];
    ctx.fillRect(x + from, y, to - from, h);
  }
}

// ---- Reading pictures ------------------------------------------------------

let reading: OffscreenCanvasRenderingContext2D | null = null;

function pixelsOf(frame: VideoFrame): Pixels {
  const width = frame.displayWidth;
  const height = frame.displayHeight;
  if (!reading || reading.canvas.width !== width || reading.canvas.height !== height) {
    reading = new OffscreenCanvas(width, height).getContext('2d', { alpha: false, willReadFrequently: true });
    if (!reading) throw new Error('no 2D canvas');
  }
  reading.drawImage(frame, 0, 0);
  return { data: reading.getImageData(0, 0, width, height).data, width, height };
}

// The share of red in the decoded rows and columns that lie outside the
// visible picture. Null where they can't be read.
async function paddingRed(frame: VideoFrame): Promise<number | null> {
  const seen = frame.visibleRect;
  if (!seen || (frame.format !== 'I420' && frame.format !== 'NV12')) return null;
  const width = frame.codedWidth;
  const height = frame.codedHeight;
  if (width === seen.width && height === seen.height) return 0;
  try {
    const rect = { x: 0, y: 0, width, height };
    const buffer = new Uint8Array(frame.allocationSize({ rect }));
    const planes = await frame.copyTo(buffer, { rect });
    // Cr is high in the red and low in the bars.
    const [plane, step, first] = frame.format === 'NV12' ? [planes[1], 2, 1] : [planes[2], 1, 0];
    let red = 0;
    let hidden = 0;
    for (let y = 0; y < height >> 1; y++) {
      for (let x = 0; x < width >> 1; x++) {
        const px = x * 2;
        const py = y * 2;
        if (px >= seen.x && px < seen.x + seen.width && py >= seen.y && py < seen.y + seen.height) continue;
        hidden++;
        if (buffer[plane.offset + y * plane.stride + x * step + first] > 180) red++;
      }
    }
    return hidden === 0 ? 0 : red / hidden;
  } catch {
    return null;
  }
}

async function decodeAll(chunks: EncodedFrame[], each: (frame: VideoFrame) => Promise<void>): Promise<void> {
  const base = chunks.find((c) => c.meta?.decoderConfig)?.meta?.decoderConfig;
  if (!base) return;
  // Software: it gives readable pixels, the padding among them.
  const software: VideoDecoderConfig = { ...base, hardwareAcceleration: 'prefer-software' };
  const config = (await VideoDecoder.isConfigSupported(software).catch(() => null))?.supported ? software : base;
  let failure: Error | null = null;
  let work = Promise.resolve();
  const decoder = new VideoDecoder({
    output: (frame) => {
      work = work
        .then(() => each(frame))
        .catch((e) => {
          failure ??= e instanceof Error ? e : new Error(String(e));
        })
        .finally(() => frame.close());
    },
    error: (e) => {
      failure ??= new Error(`decoding failed: ${e.message}`);
    },
  });
  try {
    decoder.configure(config);
    // One by one: a decoder has few pictures to lend out.
    for (const { chunk } of chunks) {
      if (failure) break;
      decoder.decode(chunk);
      await new Promise((r) => setTimeout(r, 0));
      await work;
    }
    if (!failure) await decoder.flush();
    await work;
  } finally {
    if (decoder.state !== 'closed') decoder.close();
  }
  if (failure) throw failure as Error;
}

// ---- What each way sends ---------------------------------------------------

function configAt(size: Size, framerate: number, hwPreference: CaptureConfig['hwPreference']): CaptureConfig {
  const { width, height } = size;
  return { ...DEFAULT_CAPTURE_CONFIG, width, height, framerate, bitrate: computeBitrate(width, height, framerate), hwPreference };
}

// The graphics card's encoder where the browser offers it for this size, at 60
// or else 30 fps: that one is the question here. A broadcast may get another,
// because it takes the first codec anything can encode. Without hardware, the
// encoder a broadcast gets.
async function encoderConfig(size: Size): Promise<CaptureConfig> {
  for (const fps of [60, 30]) {
    if (await probeHardwareSupport(DEFAULT_CAPTURE_CONFIG.codecPreferences, size.width, size.height, fps)) {
      return configAt(size, fps, 'hardware');
    }
  }
  return configAt(size, 60, 'auto');
}

const describeEncoder = (c: EncoderConfigured) => `${c.codec} ${c.acceleration} at ${c.framerate} fps`;

// What a broadcast of this size at 60 fps gets.
export async function broadcastEncoder(size: Size): Promise<string> {
  const encoder = new Encoder(configAt(size, 60, 'auto'), { onEncoded: () => {}, onError: () => {} });
  try {
    return describeEncoder(await encoder.configure());
  } catch {
    return 'none';
  } finally {
    encoder.dispose();
  }
}

function newEncoder(config: CaptureConfig, chunks: EncodedFrame[], failed: (e: Error) => void): Encoder {
  return new Encoder(
    config,
    { onEncoded: (f) => chunks.push(f), onError: failed },
  );
}

async function sendWhole(feed: FrameFeed): Promise<Leak> {
  let size: { width: number; height: number } | null = null;
  await feed.each('the size', (f) => {
    size = { width: f.displayWidth - (f.displayWidth % 2), height: f.displayHeight - (f.displayHeight % 2) };
    f.close();
    return true;
  });
  const chunks: EncodedFrame[] = [];
  let failure: Error | null = null;
  const encoder = newEncoder(await encoderConfig(size!), chunks, (e) => (failure = e));
  let leak = NO_LEAK;
  try {
    await encoder.configure();
    let sent = 0;
    await feed.each('the whole picture', (f) => {
      if (failure) {
        f.close();
        throw failure;
      }
      if (encoder.encode(f)) sent++;
      f.close();
      return sent >= 3;
    });
    await encoder.close();
    await decodeAll(chunks, async (f) => {
      leak = worse(leak, measureLeak(pixelsOf(f)));
    });
  } finally {
    encoder.dispose();
  }
  return leak;
}

async function sendArea(feed: FrameFeed, crop: AreaCrop, inside: PixelRect): Promise<CropResult> {
  const result: CropResult = {
    crop,
    encoders: '',
    pictures: 0,
    cut: 0,
    sent: 0,
    wrongSize: 0,
    leak: NO_LEAK,
    worstAt: '',
    padding: null,
  };
  // Each size negotiates on its own, and one may end up in software.
  const encoders: string[] = [];
  for (const group of placements(inside)) {
    const size = group[0].area;
    const chunks: EncodedFrame[] = [];
    let failure: Error | null = null;
    const encoder = newEncoder(await encoderConfig(size), chunks, (e) => (failure = e));
    const pre = new FramePreprocessor(crop);
    const names = new Map<number, string>();
    try {
      const chosen = await encoder.configure();
      encoders.push(`${size.width}x${size.height} ${describeEncoder(chosen)}`);
      result.encoders = encoders.join(', ');
      let sent = 0;
      await feed.each(`${crop}, ${group[0].name}`, (f) => {
        if (failure) {
          f.close();
          throw failure;
        }
        const { name, area } = group[Math.floor(sent / PICTURES)];
        const cut = pre.process(f, { area });
        if (!cut) return false;
        if (encoder.encode(cut)) {
          names.set(cut.timestamp, name);
          sent++;
        }
        cut.close();
        return sent >= PICTURES * group.length;
      });
      result.sent += sent;
      const cuts = pre.getStats().directCrops;
      // Refused by a full encoder counts as cut but not as sent.
      if (crop === 'copy' ? cuts === 0 : cuts >= sent) result.cut += sent;
      await encoder.close();
      await decodeAll(chunks, async (f) => {
        result.pictures++;
        if (f.displayWidth !== size.width || f.displayHeight !== size.height) result.wrongSize++;
        const leak = measureLeak(pixelsOf(f));
        if (leak.red > result.leak.red || (leak.red === result.leak.red && leak.edge > result.leak.edge)) {
          result.worstAt = names.get(f.timestamp) ?? '';
        }
        result.leak = worse(result.leak, leak);
        const padding = await paddingRed(f);
        if (padding !== null) result.padding = Math.max(result.padding ?? 0, padding);
      });
      if (failure) throw failure as Error;
    } finally {
      encoder.dispose();
    }
  }
  return result;
}

export interface SourceInfo {
  size: string;
  coded: string;
  format: string;
}

export interface LeakReport {
  source: SourceInfo;
  inside: PixelRect;
  whole: Leak;
  // What a broadcast of the area gets at 60 fps.
  broadcast: string;
  copy: CropResult;
  direct: CropResult;
  verdict: Verdict;
  why: string;
}

export async function checkLeaks(feed: FrameFeed, progress: (what: string) => void): Promise<LeakReport> {
  progress('Looking for the test picture');
  let inside: PixelRect | null = null;
  let source: SourceInfo | null = null;
  const until = performance.now() + 10_000;
  await feed.each('the test picture', (f) => {
    source = {
      size: `${f.displayWidth}x${f.displayHeight}`,
      coded: `${f.codedWidth}x${f.codedHeight}`,
      format: String(f.format),
    };
    try {
      const found = findInside(pixelsOf(f));
      // Twice the same: the page may still be laying the picture out.
      const same = found && inside && found.x === inside.x && found.y === inside.y && found.width === inside.width && found.height === inside.height;
      inside = found;
      return Boolean(same) || performance.now() > until;
    } finally {
      f.close();
    }
  });
  if (!inside || !source) {
    throw new Error('the test picture is not on the screen you picked. Pick the screen this page is on, and keep the page visible');
  }
  progress('Sending the whole picture, to see that the check notices');
  const whole = await sendWhole(feed);
  progress('Cutting with a copy');
  const copy = await sendArea(feed, 'copy', inside);
  progress('Cutting without a copy');
  const direct = await sendArea(feed, 'direct', inside);
  return { source, inside, whole, broadcast: await broadcastEncoder(inside), copy, direct, ...verdictOf(whole, copy, direct) };
}

// ---- What each way costs ---------------------------------------------------

export type Way = 'whole' | AreaCrop;

export interface Timing {
  way: Way;
  size: string;
  encoder: string;
  arrivedFps: number;
  encodedFps: number;
  refused: number;
  // The page's own work per frame, and from handing a frame over to having it
  // encoded.
  workMs: { p50: number | null; p95: number | null };
  totalMs: { p50: number | null; p95: number | null };
}

const WARM_UP_MS = 1000;

async function timeWay(feed: FrameFeed, way: Way, area: PixelRect, forMs: number) {
  const pre = new FramePreprocessor(way === 'whole' ? 'copy' : way);
  const arrived = new Map<number, number>();
  const work: number[] = [];
  const total: number[] = [];
  let encoder: Encoder | null = null;
  let chosen: EncoderConfigured | null = null;
  let failure: Error | null = null;
  let size = { width: area.width, height: area.height };
  if (way === 'whole') {
    await feed.each('the size', (f) => {
      size = { width: f.displayWidth - (f.displayWidth % 2), height: f.displayHeight - (f.displayHeight % 2) };
      f.close();
      return true;
    });
  }
  const config = await encoderConfig(size);
  let measured = 0;
  let encoded = 0;
  let refused = 0;
  let begin = 0;
  let last = 0;
  encoder = new Encoder(
    config,
    {
      onEncoded: ({ chunk }) => {
        const at = arrived.get(chunk.timestamp);
        arrived.delete(chunk.timestamp);
        if (at === undefined || at < begin) return;
        encoded++;
        total.push(performance.now() - at);
      },
      onError: (e) => (failure = e),
    },
  );
  try {
    chosen = await encoder.configure();
    begin = performance.now() + WARM_UP_MS;
    await feed.each(`timing, ${way}`, (f) => {
      const at = performance.now();
      last = at;
      if (failure) {
        f.close();
        throw failure;
      }
      const cut = pre.process(f, way === 'whole' ? {} : { area });
      if (!cut) return false;
      arrived.set(cut.timestamp, at);
      const taken = encoder!.encode(cut);
      if (!taken) arrived.delete(cut.timestamp);
      cut.close();
      if (at >= begin) {
        measured++;
        if (!taken) refused++;
        work.push(performance.now() - at);
      }
      return at >= begin + forMs;
    });
    const seconds = Math.max(0.001, (last - begin) / 1000);
    await encoder.close();
    return { chosen, size, seconds, measured, encoded, refused, work, total };
  } finally {
    encoder.dispose();
  }
}

// The middle of the inside at 1080p, a size every encoder handles.
function middle1080(inside: PixelRect): PixelRect | null {
  if (inside.width <= 1920 || inside.height <= 1080) return null;
  const even = (n: number) => Math.floor(n / 2) * 2;
  return { x: inside.x + even((inside.width - 1920) / 2), y: inside.y + even((inside.height - 1080) / 2), width: 1920, height: 1080 };
}

export async function timeWays(feed: FrameFeed, inside: PixelRect, progress: (what: string) => void, forMs = 2500): Promise<Timing[]> {
  const small = middle1080(inside);
  const cases: { way: Way; area: PixelRect }[] = [
    { way: 'whole', area: inside },
    ...[inside, small].flatMap((area) => (area ? (['copy', 'direct'] as const).map((way) => ({ way, area })) : [])),
  ];
  const rounds: Awaited<ReturnType<typeof timeWay>>[][] = cases.map(() => []);
  // There and back, so a machine that warms up doesn't favour one of them.
  const order = [...cases.keys(), ...[...cases.keys()].reverse()];
  for (const [n, i] of order.entries()) {
    progress(`Timing ${n + 1} of ${order.length}`);
    rounds[i].push(await timeWay(feed, cases[i].way, cases[i].area, forMs));
  }
  return cases.map(({ way }, i) => {
    const r = rounds[i];
    const sum = (of: (x: (typeof r)[number]) => number) => r.reduce((n, x) => n + of(x), 0);
    const spread = (values: number[]) => ({ p50: percentile(values, 0.5), p95: percentile(values, 0.95) });
    return {
      way,
      size: `${r[0].size.width}x${r[0].size.height}`,
      encoder: describeEncoder(r[0].chosen),
      arrivedFps: sum((x) => x.measured) / sum((x) => x.seconds),
      encodedFps: sum((x) => x.encoded) / sum((x) => x.seconds),
      refused: sum((x) => x.refused),
      workMs: spread(r.flatMap((x) => x.work)),
      totalMs: spread(r.flatMap((x) => x.total)),
    };
  });
}
