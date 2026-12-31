// Runs the checks of #/debug/area-crop (docs/105 PA0) through the code a
// broadcast uses: FramePreprocessor, the Encoder and its codec negotiation.
import { shrunkArea, shrunkCaptureWidth, type PixelRect, type Size } from '../../media/area';
import {
  BARS,
  findInside,
  measureLeak,
  NO_LEAK,
  OUTSIDE,
  percentile,
  placements,
  stampAge,
  stampBits,
  stampBlocks,
  verdictOf,
  worse,
  type CropResult,
  type Leak,
  type Pixels,
  type Placement,
  type Verdict,
} from '../../media/areaCropCheck';
import { Encoder, probeHardwareSupport, type EncodedFrame, type EncoderConfigured } from '../../media/encoder';
import { computeBitrate, computeTargetSize, type ResolutionRung } from '../../media/ladder';
import { cropDirect, FramePreprocessor, type AreaCrop } from '../../media/preprocess';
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
  stampMs?: number,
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
  if (stampMs === undefined) return;
  const bits = stampBits(stampMs);
  for (const [i, b] of stampBlocks({ x, y, width: w, height: h }).entries()) {
    ctx.fillStyle = BARS[bits[i]];
    ctx.fillRect(b.x, b.y, b.width + 1, b.height);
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

// A way to turn a captured frame into what the encoder gets.
export interface Way {
  name: string;
  copies: boolean;
  sizeOf(area: Size): Size;
  // `cut` takes the frame. `direct` counts the ones made without a copy.
  start(): { cut(frame: VideoFrame, area: PixelRect): VideoFrame | null; direct(): number };
}

// What a broadcast does, at a quality setting.
export function broadcastWay(name: string, crop: AreaCrop, rung: ResolutionRung = 'native'): Way {
  return {
    name,
    copies: crop === 'copy',
    sizeOf: ({ width, height }) => computeTargetSize(width, height, rung) ?? { width, height },
    start: () => {
      const pre = new FramePreprocessor(crop);
      pre.setTarget(rung, 'native');
      return { cut: (frame, area) => pre.process(frame, { area }), direct: () => pre.getStats().directCrops };
    },
  };
}

// Not in a broadcast yet: cut without a copy, and the encoder scales.
export function encoderScalesWay(name: string, rung: ResolutionRung): Way {
  const sizeOf = ({ width, height }: Size) => computeTargetSize(width, height, rung) ?? { width, height };
  return {
    name,
    copies: false,
    sizeOf,
    start: () => {
      let direct = 0;
      return {
        cut: (frame, area) => {
          const out = cropDirect(frame, area, sizeOf(area));
          frame.close();
          if (out) direct++;
          return out;
        },
        direct: () => direct,
      };
    },
  };
}

const COPY = broadcastWay('area, copy', 'copy');
const DIRECT = broadcastWay('area, no copy', 'direct');

async function sendArea(feed: FrameFeed, way: Way, groups: Placement[][]): Promise<CropResult> {
  const result: CropResult = {
    way: way.name,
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
  for (const group of groups) {
    const size = way.sizeOf(group[0].area);
    const chunks: EncodedFrame[] = [];
    let failure: Error | null = null;
    const encoder = newEncoder(await encoderConfig(size), chunks, (e) => (failure = e));
    const cutter = way.start();
    const names = new Map<number, string>();
    try {
      const chosen = await encoder.configure();
      encoders.push(`${size.width}x${size.height} ${describeEncoder(chosen)}`);
      result.encoders = encoders.join(', ');
      let sent = 0;
      let missed = 0;
      await feed.each(`${way.name}, ${group[0].name}`, (f) => {
        if (failure) {
          f.close();
          throw failure;
        }
        const { name, area } = group[Math.floor(sent / PICTURES)];
        const cut = cutter.cut(f, area);
        if (!cut) return ++missed >= PICTURES;
        if (encoder.encode(cut)) {
          names.set(cut.timestamp, name);
          sent++;
        }
        cut.close();
        return sent >= PICTURES * group.length;
      });
      result.sent += sent;
      const cuts = cutter.direct();
      // Refused by a full encoder counts as cut but not as sent.
      if (way.copies ? cuts === 0 : cuts >= sent) result.cut += sent;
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

function describeSource(f: VideoFrame): SourceInfo {
  return { size: `${f.displayWidth}x${f.displayHeight}`, coded: `${f.codedWidth}x${f.codedHeight}`, format: String(f.format) };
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

async function findPicture(feed: FrameFeed, progress: (what: string) => void): Promise<{ source: SourceInfo; inside: PixelRect }> {
  progress('Looking for the test picture');
  let inside: PixelRect | null = null;
  let source: SourceInfo | null = null;
  const until = performance.now() + 10_000;
  await feed.each('the test picture', (f) => {
    source = describeSource(f);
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
  return { source, inside };
}

export async function checkLeaks(feed: FrameFeed, progress: (what: string) => void): Promise<LeakReport> {
  const { source, inside } = await findPicture(feed, progress);
  progress('Sending the whole picture, to see that the check notices');
  const whole = await sendWhole(feed);
  progress('Cutting with a copy');
  const copy = await sendArea(feed, COPY, placements(inside));
  progress('Cutting without a copy');
  const direct = await sendArea(feed, DIRECT, placements(inside));
  return { source, inside, whole, broadcast: await broadcastEncoder(inside), copy, direct, ...verdictOf(whole, copy, direct) };
}

// ---- What each way costs ---------------------------------------------------

export interface Spread {
  p50: number | null;
  p95: number | null;
}
const spreadOf = (values: number[]): Spread => ({ p50: percentile(values, 0.5), p95: percentile(values, 0.95) });

export interface Timing {
  way: string;
  size: string;
  encoder: string;
  arrivedFps: number;
  encodedFps: number;
  refused: number;
  // The page's own work per frame, and from handing a frame over to having it
  // encoded.
  workMs: Spread;
  totalMs: Spread;
}

const WARM_UP_MS = 1000;

// What is timed: an area cut some way, or the whole capture.
interface Case {
  way: Way | null;
  area: PixelRect;
}
const nameOf = (c: Case) => c.way?.name ?? 'whole capture';

async function timeWay(feed: FrameFeed, { way, area }: Case, forMs: number) {
  const cutter = way?.start();
  const arrived = new Map<number, number>();
  const work: number[] = [];
  const total: number[] = [];
  let encoder: Encoder | null = null;
  let chosen: EncoderConfigured | null = null;
  let failure: Error | null = null;
  let size = way ? way.sizeOf(area) : { width: area.width, height: area.height };
  if (!way) {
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
    await feed.each(`timing, ${way?.name ?? 'whole'}`, (f) => {
      const at = performance.now();
      last = at;
      if (failure) {
        f.close();
        throw failure;
      }
      const cut = cutter ? cutter.cut(f, area) : f;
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

export function timeWays(feed: FrameFeed, inside: PixelRect, progress: (what: string) => void): Promise<Timing[]> {
  const small = middle1080(inside);
  return timeCases(feed, progress, [
    { way: null, area: inside },
    ...[inside, small].flatMap((area) => (area ? [COPY, DIRECT].map((way) => ({ way, area })) : [])),
  ]);
}

async function timeCases(feed: FrameFeed, progress: (what: string) => void, cases: Case[], forMs = 2500): Promise<Timing[]> {
  const rounds: Awaited<ReturnType<typeof timeWay>>[][] = cases.map(() => []);
  // There and back, so a machine that warms up doesn't favour one of them.
  const order = [...cases.keys(), ...[...cases.keys()].reverse()];
  for (const [n, i] of order.entries()) {
    progress(`Timing ${n + 1} of ${order.length}`);
    rounds[i].push(await timeWay(feed, cases[i], forMs));
  }
  return cases.map((c, i) => {
    const r = rounds[i];
    const sum = (of: (x: (typeof r)[number]) => number) => r.reduce((n, x) => n + of(x), 0);
    return {
      way: nameOf(c),
      size: `${r[0].size.width}x${r[0].size.height}`,
      encoder: describeEncoder(r[0].chosen),
      arrivedFps: sum((x) => x.measured) / sum((x) => x.seconds),
      encodedFps: sum((x) => x.encoded) / sum((x) => x.seconds),
      refused: sum((x) => x.refused),
      workMs: spreadOf(r.flatMap((x) => x.work)),
      totalMs: spreadOf(r.flatMap((x) => x.total)),
    };
  });
}

// ---- An area wider than the quality setting --------------------------------

// How old the captured pictures are when they arrive: what the browser spends
// before gawk sees them, shrinking included. Reading a picture costs time, so
// this runs on its own.
async function captureAge(feed: FrameFeed, inside: PixelRect): Promise<Spread> {
  const canvas = new OffscreenCanvas(inside.width, 8);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) throw new Error('no 2D canvas');
  const blocks = stampBlocks(inside);
  const ages: number[] = [];
  const until = performance.now() + 2500;
  await feed.each('the age of the pictures', (f) => {
    const now = performance.now();
    const middle = Math.floor(blocks[0].y + blocks[0].height / 2);
    ctx.drawImage(f, inside.x, middle, inside.width, 8, 0, 0, inside.width, 8);
    f.close();
    const { data } = ctx.getImageData(0, 4, inside.width, 1);
    const bits = blocks.map((b) => {
      const i = Math.floor(b.x - inside.x + b.width / 2) * 4;
      return data[i + 2] > data[i + 1] ? 1 : 0;
    });
    ages.push(stampAge(bits, now));
    return now >= until;
  });
  return spreadOf(ages);
}

export interface WideReport {
  source: SourceInfo;
  inside: PixelRect;
  // The first way: the encoder scales.
  scaled: { copy: CropResult; direct: CropResult; verdict: Verdict; why: string };
  nativeAge: Spread;
  timings: Timing[];
  // The second: the browser shrinks the capture. A string says why it couldn't
  // be tried.
  shrunk:
    | {
        askedWidth: number;
        source: SourceInfo;
        copy: CropResult;
        direct: CropResult;
        verdict: Verdict;
        why: string;
        age: Spread;
        timings: Timing[];
      }
    | string;
}

const RUNG = 1080;
const LONGEST = 1920;
const TODAY = broadcastWay('today: copy, then scale', 'copy', RUNG);
const ENCODER_SCALES = encoderScalesWay('A: encoder scales', RUNG);
const SHRUNK_COPY = broadcastWay('shrunk capture, copy', 'copy');
const SHRUNK_DIRECT = broadcastWay('B: shrunk capture', 'direct');

export async function checkWide(
  feed: FrameFeed,
  track: MediaStreamTrack,
  progress: (what: string) => void,
): Promise<WideReport> {
  const { source, inside } = await findPicture(feed, progress);
  const native = await sizeNow(feed);
  const captureWidth = shrunkCaptureWidth(inside, native, LONGEST);
  if (captureWidth === null) {
    throw new Error(`the area is only ${inside.width}x${inside.height} here, and nothing up to ${LONGEST} is shrunk. Use a wider screen, or maximise the window`);
  }
  // Nearly the whole inside, so the corners are wide areas too.
  const groups = placements(inside, 0.93);

  progress('Sending the whole picture, to see that the check notices');
  const whole = await sendWhole(feed);
  progress("Today's way: copy, then scale");
  const copy = await sendArea(feed, TODAY, groups);
  progress('A: the encoder scales');
  const direct = await sendArea(feed, ENCODER_SCALES, groups);
  const scaled = { copy, direct, ...verdictOf(whole, copy, direct) };
  progress('How old the pictures are');
  const nativeAge = await captureAge(feed, inside);
  const cases: Case[] = [TODAY, ...(direct.sent > 0 ? [ENCODER_SCALES] : [])].map((way) => ({ way, area: inside }));
  const timings = await timeCases(feed, progress, cases);
  const report = { source, inside, scaled, nativeAge, timings };

  progress('B: asking the browser for a smaller capture');
  try {
    await track.applyConstraints({ width: { max: captureWidth }, frameRate: { max: 60 } });
  } catch (e) {
    return { ...report, shrunk: `the browser refused: ${e instanceof Error ? e.message : String(e)}` };
  }
  let small: Size | null = null;
  let smallSource: SourceInfo | null = null;
  const until = performance.now() + 5000;
  await feed.each('the smaller capture', (f) => {
    if (f.displayWidth < native.width) {
      small = { width: f.displayWidth, height: f.displayHeight };
      smallSource = describeSource(f);
    }
    f.close();
    return small !== null || performance.now() > until;
  });
  if (!small || !smallSource) return { ...report, shrunk: `asked for ${captureWidth} wide, but the pictures kept their size` };
  const mapped = (area: PixelRect) => {
    const out = shrunkArea(area, native, small!);
    if (!out) throw new Error('the shrunk area is empty');
    return out;
  };
  const smallGroups = groups.map((g) => g.map((p) => ({ ...p, area: mapped(p.area) })));
  const smallWhole = await sendWhole(feed);
  const smallCopy = await sendArea(feed, SHRUNK_COPY, smallGroups);
  progress('B: cutting from the smaller capture');
  const smallDirect = await sendArea(feed, SHRUNK_DIRECT, smallGroups);
  progress('How old the pictures are');
  const [kx, ky] = [(small as Size).width / native.width, (small as Size).height / native.height];
  const age = await captureAge(feed, { x: inside.x * kx, y: inside.y * ky, width: inside.width * kx, height: inside.height * ky });
  return {
    ...report,
    shrunk: {
      askedWidth: captureWidth,
      source: smallSource,
      copy: smallCopy,
      direct: smallDirect,
      ...verdictOf(smallWhole, smallCopy, smallDirect),
      age,
      timings: await timeCases(feed, progress, [{ way: SHRUNK_DIRECT, area: mapped(inside) }]),
    },
  };
}

async function sizeNow(feed: FrameFeed): Promise<Size> {
  let size: Size | null = null;
  await feed.each('the size', (f) => {
    size = { width: f.displayWidth, height: f.displayHeight };
    f.close();
    return true;
  });
  return size!;
}
