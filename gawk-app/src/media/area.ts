// R102 (docs/105): the part of a screen a broadcaster shares. Pure geometry:
// an area is stored as fractions of the source and turned into even pixels
// from the frame in hand (D2).

export interface AreaRect {
  // Fractions of the source, 0 to 1.
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface PixelRect extends Size {
  x: number;
  y: number;
}

// What "Share this area" hands the pipeline: the area, and the source it was
// drawn on. The area holds only on a source of the same shape (D4).
export interface AreaChoice {
  rect: AreaRect;
  source: Size;
}

// What a broadcast with an area sends: that area, or the whole screen because
// the broadcaster chose it. Never the whole screen by default (D4).
export type AreaTarget = AreaChoice | 'whole';

// The editor's orders to a running broadcast (D5).
export type AreaCommand =
  // The editor opened: no picture leaves until one of the next two.
  | { op: 'hold' }
  | { op: 'apply'; target: AreaTarget }
  // Back to the target that was live, if it still fits the source.
  | { op: 'cancel' };

// The smallest area, in source pixels (D9).
export const MIN_AREA: Size = { width: 320, height: 180 };

// A shape change under this is rounding (D4).
const ASPECT_TOLERANCE = 0.01;

function evenFloor(n: number): number {
  const f = Math.floor(n);
  return f - (f % 2);
}

function evenRound(n: number): number {
  return Math.round(n / 2) * 2;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function sameShape(a: Size, b: Size): boolean {
  if (!(a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0)) return false;
  return Math.abs((a.width * b.height) / (a.height * b.width) - 1) < ASPECT_TOLERANCE;
}

// The area's pixels in a source of this size. Width and height are rounded on
// their own, so an area has one pixel size wherever it is moved; the corner is
// then moved inside. Null when there is no usable area.
export function areaPixels(rect: AreaRect, source: Size): PixelRect | null {
  if (![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite)) return null;
  const width = Math.min(evenRound(rect.width * source.width), evenFloor(source.width));
  const height = Math.min(evenRound(rect.height * source.height), evenFloor(source.height));
  if (!(width >= 2 && height >= 2)) return null;
  return {
    x: clamp(evenRound(rect.left * source.width), 0, evenFloor(source.width - width)),
    y: clamp(evenRound(rect.top * source.height), 0, evenFloor(source.height - height)),
    width,
    height,
  };
}

export function areaFromPixels(px: PixelRect, source: Size): AreaRect {
  return {
    left: px.x / source.width,
    top: px.y / source.height,
    width: px.width / source.width,
    height: px.height / source.height,
  };
}

// The pixels a target takes from a source: null when the target doesn't fit
// it any more (another shape), which means nothing may be sent.
export function targetPixels(target: AreaTarget, source: Size): PixelRect | null {
  if (target === 'whole') return { x: 0, y: 0, width: source.width, height: source.height };
  return sameShape(target.source, source) ? areaPixels(target.rect, source) : null;
}

// ---- An area the browser shrinks (docs/105 §5.1) ---------------------------
//
// An area larger than the quality setting can be shrunk by asking the browser
// for a smaller capture. Shrinking blends pixels across the area's edges, so
// what is cut from the smaller capture starts a pixel further in.

const SHRUNK_TRIM = 4;

// The capture width at which the area's longer side comes out `longest`
// pixels once trimmed; null when it already fits.
export function shrunkCaptureWidth(area: Size, source: Size, longest: number): number | null {
  const longer = Math.max(area.width, area.height);
  if (longer <= longest) return null;
  return Math.ceil((source.width * (longest + SHRUNK_TRIM)) / longer);
}

// The area in the smaller capture, on even pixels, with nothing blended from
// outside. One size wherever it is moved. Null when nothing usable is left.
export function shrunkArea(area: PixelRect, source: Size, shrunk: Size): PixelRect | null {
  const axis = (start: number, length: number, from: number, to: number): [number, number] => [
    Math.ceil(((start * to) / from + 1) / 2) * 2,
    evenFloor((length * to) / from) - SHRUNK_TRIM,
  ];
  const [x, width] = axis(area.x, area.width, source.width, shrunk.width);
  const [y, height] = axis(area.y, area.height, source.height, shrunk.height);
  return width >= 2 && height >= 2 ? { x, y, width, height } : null;
}

// ---- The editor's edits, all in source pixels ----------------------------

function minSize(source: Size): Size {
  return { width: Math.min(MIN_AREA.width, source.width), height: Math.min(MIN_AREA.height, source.height) };
}

// The nearest of `lines` within `reach` of `at`, else `at`.
function snap(at: number, lines: number[], reach: number): number {
  let best = at;
  let distance = reach;
  for (const line of lines) {
    const d = Math.abs(line - at);
    if (d <= distance) {
      best = line;
      distance = d;
    }
  }
  return best;
}

// The source's edges, thirds and half (D9).
function guides(length: number): number[] {
  return [0, length / 3, length / 2, (length * 2) / 3, length];
}

function moveAxis(start: number, size: number, length: number, reach: number): number {
  const max = length - size;
  const at = clamp(start, 0, max);
  if (reach <= 0) return at;
  const byStart = snap(at, guides(length), reach) - at;
  const byEnd = snap(at + size, guides(length), reach) - (at + size);
  const byCentre = snap(at + size / 2, [length / 2], reach) - (at + size / 2);
  const shifts = [byStart, byEnd, byCentre].filter((s) => s !== 0);
  if (shifts.length === 0) return at;
  return clamp(at + shifts.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)), 0, max);
}

// Moves without changing the size. `reach` is how far, in source pixels, a
// guide pulls; 0 turns snapping off.
export function moveArea(px: PixelRect, dx: number, dy: number, source: Size, reach = 0): PixelRect {
  return {
    ...px,
    x: moveAxis(px.x + dx, px.width, source.width, reach),
    y: moveAxis(px.y + dy, px.height, source.height, reach),
  };
}

// Which edges a handle moves: -1 left/top, 1 right/bottom, 0 neither.
export interface Handle {
  h: -1 | 0 | 1;
  v: -1 | 0 | 1;
}

const WIDE = 16 / 9;

// Resizes by moving the handle's edges; the opposite edges stay put.
export function resizeArea(px: PixelRect, handle: Handle, dx: number, dy: number, source: Size, reach = 0): PixelRect {
  const min = minSize(source);
  let left = px.x;
  let right = px.x + px.width;
  let top = px.y;
  let bottom = px.y + px.height;
  const xs = guides(source.width);
  const ys = guides(source.height);
  if (handle.h < 0) left = clamp(snap(left + dx, xs, reach), 0, Math.max(0, right - min.width));
  if (handle.h > 0) right = clamp(snap(right + dx, xs, reach), Math.min(source.width, left + min.width), source.width);
  if (handle.v < 0) top = clamp(snap(top + dy, ys, reach), 0, Math.max(0, bottom - min.height));
  if (handle.v > 0) bottom = clamp(snap(bottom + dy, ys, reach), Math.min(source.height, top + min.height), source.height);

  // Near 16:9, become 16:9, by moving an edge the handle holds.
  if (reach > 0) {
    const width = right - left;
    const height = bottom - top;
    const wantHeight = width / WIDE;
    const wantWidth = height * WIDE;
    if (handle.v !== 0 && Math.abs(wantHeight - height) <= reach && wantHeight >= min.height) {
      if (handle.v < 0 && bottom - wantHeight >= 0) top = bottom - wantHeight;
      else if (handle.v > 0 && top + wantHeight <= source.height) bottom = top + wantHeight;
    } else if (handle.v === 0 && Math.abs(wantWidth - width) <= reach && wantWidth >= min.width) {
      if (handle.h < 0 && right - wantWidth >= 0) left = right - wantWidth;
      else if (handle.h > 0 && left + wantWidth <= source.width) right = left + wantWidth;
    }
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// A new area dragged from one point to another, at least the smallest size.
export function drawArea(from: { x: number; y: number }, to: { x: number; y: number }, source: Size, reach = 0): PixelRect {
  const x = clamp(from.x, 0, source.width);
  const y = clamp(from.y, 0, source.height);
  const min = minSize(source);
  const handle: Handle = { h: to.x < x ? -1 : 1, v: to.y < y ? -1 : 1 };
  // Start as the smallest area on the drag's side of the point, inside.
  const start: PixelRect = {
    x: clamp(handle.h < 0 ? x - min.width : x, 0, source.width - min.width),
    y: clamp(handle.v < 0 ? y - min.height : y, 0, source.height - min.height),
    width: min.width,
    height: min.height,
  };
  const edgeX = handle.h < 0 ? start.x : start.x + start.width;
  const edgeY = handle.v < 0 ? start.y : start.y + start.height;
  // Only ever grow from the smallest.
  const dx = handle.h < 0 ? Math.min(0, to.x - edgeX) : Math.max(0, to.x - edgeX);
  const dy = handle.v < 0 ? Math.min(0, to.y - edgeY) : Math.max(0, to.y - edgeY);
  return resizeArea(start, handle, dx, dy, source, reach);
}

// The largest centred 16:9 area; on a source that already is about 16:9, a
// smaller one, since the whole screen is not a part of it.
export function wideArea(source: Size): PixelRect {
  const scale = source.width / source.height > WIDE * 1.05 || source.width / source.height < WIDE / 1.05 ? 1 : 2 / 3;
  const width = Math.min(source.width, source.height * WIDE) * scale;
  const height = width / WIDE;
  return { x: (source.width - width) / 2, y: (source.height - height) / 2, width, height };
}
