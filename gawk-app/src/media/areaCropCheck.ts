// The measuring half of #/debug/area-crop (docs/105 PA0), free of the DOM.
//
// The test picture is red all over, with moving green and blue bars in the
// middle: the "inside". A crop of the inside must decode without red. Every
// way an encoder can ignore or misplace a crop brings some in.
import type { PixelRect, Size } from './area';

export const OUTSIDE = 'rgb(210, 0, 0)';
export const BARS = ['rgb(0, 170, 0)', 'rgb(0, 0, 190)'] as const;

export interface Pixels extends Size {
  data: ArrayLike<number>; // RGBA
}

// How much of a pixel is the outside's red: 0 for the bars, 1 for the red.
function redShare(data: ArrayLike<number>, i: number): number {
  return (data[i] - Math.max(data[i + 1], data[i + 2]) + 170) / 380;
}

const isOutside = (share: number) => share > 0.6;
const isInside = (share: number) => share < 0.3;

// The longest run of inside pixels with outside on both ends, as [start, end).
function insideRun(share: (at: number) => number, length: number): [number, number] | null {
  let best: [number, number] | null = null;
  let start = -1; // of the run being read, -1 outside one
  let end = -1;
  let red = -1; // the last outside pixel seen
  for (let at = 0; at < length; at++) {
    const s = share(at);
    // Up to three blended pixels may lie between the red and the bars.
    if (isInside(s)) {
      if (start < 0 && red >= 0 && at - red <= 4) start = at;
      end = at + 1;
    } else if (isOutside(s)) {
      if (start >= 0 && at - end <= 3 && (!best || end - start > best[1] - best[0])) best = [start, end];
      start = -1;
      red = at;
    } else if (start >= 0 && at - end >= 3) {
      start = -1; // the run ends in something that is not the picture
    }
  }
  return best;
}

// The inside of the test picture in a captured screen, on even pixels; null
// when the picture isn't there. The rest of the screen may show anything.
export function findInside({ data, width, height }: Pixels): PixelRect | null {
  let row: [number, number] | null = null;
  const rows: number[] = [];
  for (let y = 0; y < height; y += 8) {
    const run = insideRun((x) => redShare(data, (y * width + x) * 4), width);
    if (!run || run[1] - run[0] < 64) continue;
    if (row && Math.abs(run[0] - row[0]) <= 2 && Math.abs(run[1] - row[1]) <= 2) rows.push(y);
    else if (!row || run[1] - run[0] > row[1] - row[0]) {
      row = run;
      rows.length = 0;
      rows.push(y);
    }
  }
  if (!row) return null;
  const rowAt = rows[rows.length >> 1];
  const middle = (row[0] + row[1]) >> 1;
  const column = insideRun((y) => redShare(data, (y * width + middle) * 4), height);
  if (!column || rowAt < column[0] || rowAt >= column[1]) return null;
  const x = Math.ceil(row[0] / 2) * 2;
  const y = Math.ceil(column[0] / 2) * 2;
  const w = Math.floor((row[1] - x) / 2) * 2;
  const h = Math.floor((column[1] - y) / 2) * 2;
  return w >= 64 && h >= 64 ? { x, y, width: w, height: h } : null;
}

export interface Placement {
  name: string;
  area: PixelRect;
}

// What is cut in one go, all of one size so the encoder is set up once and the
// area moves under it: the whole inside, then its four corners.
export function placements(inside: PixelRect, share = 0.55): Placement[][] {
  // Even, and not a multiple of 16, so the encoder has to pad.
  const part = (length: number) => {
    const n = Math.floor((length * share) / 2) * 2;
    return n % 16 === 0 ? n - 2 : n;
  };
  const width = part(inside.width);
  const height = part(inside.height);
  const right = inside.x + inside.width - width;
  const bottom = inside.y + inside.height - height;
  const at = (name: string, x: number, y: number) => ({ name, area: { x, y, width, height } });
  return [
    [{ name: 'large', area: inside }],
    [
      at('top left', inside.x, inside.y),
      at('top right', right, inside.y),
      at('bottom left', inside.x, bottom),
      at('bottom right', right, bottom),
    ],
  ];
}

export interface Leak {
  // The share of pixels that are the outside's red.
  red: number;
  // The reddest line of pixels at an edge, 0 to 1: a blended edge.
  edge: number;
}

export const NO_LEAK: Leak = { red: 0, edge: 0 };

export function measureLeak({ data, width, height }: Pixels): Leak {
  let red = 0;
  for (let i = 0; i < width * height * 4; i += 4) if (isOutside(redShare(data, i))) red++;
  const line = (count: number, at: (n: number) => number) => {
    let sum = 0;
    for (let n = 0; n < count; n++) sum += redShare(data, at(n) * 4);
    return sum / count;
  };
  let edge = 0;
  for (const d of [0, 1]) {
    edge = Math.max(
      edge,
      line(width, (x) => d * width + x),
      line(width, (x) => (height - 1 - d) * width + x),
      line(height, (y) => y * width + d),
      line(height, (y) => y * width + width - 1 - d),
    );
  }
  return { red: red / (width * height), edge };
}

export const worse = (a: Leak, b: Leak): Leak => ({ red: Math.max(a.red, b.red), edge: Math.max(a.edge, b.edge) });

export interface CropResult {
  way: string;
  // Every size cut, with the encoder it got.
  encoders: string;
  // Pictures decoded, and how many of them were cut the way asked.
  pictures: number;
  cut: number;
  sent: number;
  wrongSize: number;
  leak: Leak;
  worstAt: string;
  // Red in the rows and columns the encoder pads with and tells players to
  // hide: they are sent too. Null when this browser doesn't let us read them.
  padding: number | null;
}

export type Verdict = 'safe' | 'unsafe' | 'unsupported' | 'inconclusive';

// `whole`: the red found when the whole picture was encoded on purpose. If the
// check can't see that, it can't see a leak either.
export function verdictOf(whole: Leak, copy: CropResult, direct: CropResult): { verdict: Verdict; why: string } {
  if (whole.red < 0.01) return { verdict: 'inconclusive', why: 'the check could not see the outside even when it was sent on purpose' };
  if (copy.pictures === 0 || copy.leak.red > 0) return { verdict: 'inconclusive', why: 'the copy itself did not come out clean' };
  if (direct.sent === 0 || direct.cut < direct.sent) {
    return { verdict: 'unsupported', why: 'these frames cannot be cut without a copy here' };
  }
  if (direct.pictures < direct.sent) return { verdict: 'inconclusive', why: 'not every picture could be decoded' };
  if (direct.encoders !== copy.encoders) {
    return { verdict: 'inconclusive', why: 'the two ways did not get the same encoder' };
  }
  if (direct.wrongSize > 0) return { verdict: 'unsafe', why: 'pictures came out at another size than the area' };
  if (direct.leak.red > 0) return { verdict: 'unsafe', why: `the outside was sent (${direct.worstAt})` };
  if (direct.leak.edge > copy.leak.edge + 0.05) return { verdict: 'unsafe', why: `the outside bleeds into the edge (${direct.worstAt})` };
  if ((direct.padding ?? 0) > 0.01) return { verdict: 'unsafe', why: 'the outside was sent in the hidden padding' };
  return { verdict: 'safe', why: 'nothing outside the area was sent' };
}

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

// ---- The time a picture was drawn, written in it ---------------------------
//
// A row of blocks in the middle of the inside, blue for 1 and green for 0:
// milliseconds, modulo 2^STAMP_BITS. It tells how old a captured picture is.

const STAMP_BITS = 14;

// One rectangle per bit, the lowest first.
export function stampBlocks(inside: PixelRect): PixelRect[] {
  const side = inside.width / (STAMP_BITS + 6);
  const y = inside.y + inside.height / 2 - side / 2;
  return Array.from({ length: STAMP_BITS }, (_, i) => ({ x: inside.x + (3 + i) * side, y, width: side, height: side }));
}

export function stampBits(ms: number): number[] {
  const n = Math.floor(ms) % 2 ** STAMP_BITS;
  return Array.from({ length: STAMP_BITS }, (_, i) => (n >> i) & 1);
}

export function stampAge(bits: readonly number[], nowMs: number): number {
  const drawn = bits.reduce((n, bit, i) => n + bit * 2 ** i, 0);
  const span = 2 ** STAMP_BITS;
  return (((nowMs - drawn) % span) + span) % span;
}
