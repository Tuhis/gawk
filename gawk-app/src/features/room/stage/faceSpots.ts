// Where a dragged face sits (R89 CM10, docs/93 §5.5, D28, D29). Pure, like
// stagePeople.ts: the room view hands it the stage's measurements and draws
// what comes back.
//
// A spot is a pair of fractions of the room a face has to travel in an area:
// x 0 is flush with the area's left edge and 1 with its right, y the same
// from top to bottom. A spot survives a window resize, and a face snapped to
// an edge stays on it.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Spot {
  x: number;
  y: number;
}

// Let go this close to an edge of its area, a face lands flush on it; at two
// edges, in the corner.
export const SNAP_PX = 24;
// The least air between two faces, or a face and a thumbnail, in Focus.
export const FACE_GAP_PX = 8;
// The resolver looks for a free place on a grid this fine.
export const SEARCH_STEP_PX = 8;
// Focus: how far the column and the thumbnails stand off the stage's sides
// (the stylesheet's 1.5rem and 1rem), where the thumbnails start (the room's
// --strip-top) and the gap between two of them (--strip-gap).
export const COLUMN_SIDE_PX = 24;
export const STRIP_SIDE_PX = 16;
export const STRIP_TOP_PX = 72;
export const STRIP_GAP_PX = 8;
// What a bubble's name chip hangs below it (stage.module.css' .name).
export const NAME_CHIP_PX = 12;

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

// The box a face of that size takes at a spot of the area.
export function rectAt(spot: Spot, size: { w: number; h: number }, area: Rect): Rect {
  return {
    x: area.x + clamp01(spot.x) * Math.max(0, area.w - size.w),
    y: area.y + clamp01(spot.y) * Math.max(0, area.h - size.h),
    w: size.w,
    h: size.h,
  };
}

// The spot of a face let go with its box's top left at (left, top): inside
// the area, and on an edge when it is within SNAP_PX of one.
export function snapSpot(left: number, top: number, size: { w: number; h: number }, area: Rect): Spot {
  const axis = (pos: number, start: number, room: number) => {
    if (room <= 0) return 0;
    const off = pos - start;
    if (off < SNAP_PX) return 0;
    if (room - off < SNAP_PX) return 1;
    return clamp01(off / room);
  };
  return {
    x: axis(left, area.x, area.w - size.w),
    y: axis(top, area.y, area.h - size.h),
  };
}

function overlaps(a: Rect, b: Rect, gap: number): boolean {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}

function free(r: Rect, taken: readonly Rect[], gap: number): boolean {
  return taken.every((t) => !overlaps(r, t, gap));
}

// The free box nearest the wanted one, on SEARCH_STEP_PX rings around it and
// inside the area; null when the area has no room left for it.
export function nearestFree(want: Rect, area: Rect, taken: readonly Rect[], gap = FACE_GAP_PX): Rect | null {
  const maxX = area.x + Math.max(0, area.w - want.w);
  const maxY = area.y + Math.max(0, area.h - want.h);
  const at = (x: number, y: number): Rect => ({
    x: Math.min(maxX, Math.max(area.x, x)),
    y: Math.min(maxY, Math.max(area.y, y)),
    w: want.w,
    h: want.h,
  });
  const start = at(want.x, want.y);
  if (free(start, taken, gap)) return start;
  // Rings by Chebyshev distance; a ring's best is kept until no later ring
  // can be nearer (its inner edge is farther than the best found).
  const rings = Math.ceil(Math.max(area.w, area.h) / SEARCH_STEP_PX) + 1;
  let best: Rect | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  for (let r = 1; r <= rings; r++) {
    if (best && r * SEARCH_STEP_PX > bestD) break;
    for (let i = -r; i <= r; i++) {
      for (const [dx, dy] of [
        [i, -r],
        [i, r],
        [-r, i],
        [r, i],
      ] as const) {
        const c = at(start.x + dx * SEARCH_STEP_PX, start.y + dy * SEARCH_STEP_PX);
        const d = Math.hypot(c.x - start.x, c.y - start.y);
        if (d >= bestD || !free(c, taken, gap)) continue;
        best = c;
        bestD = d;
      }
    }
  }
  return best;
}

export interface PlacedFace<K> {
  key: K;
  spot: Spot;
}

// Every dragged face's box, in the order they were placed: each takes its
// spot if it is free and else the nearest free place, so no two faces (and
// no face and an obstacle) ever overlap. Null for a face with no room left:
// it goes back to the column for now.
export function resolveSpots<K>(
  faces: readonly PlacedFace<K>[],
  size: { w: number; h: number },
  area: Rect,
  obstacles: readonly Rect[],
): Map<K, Rect | null> {
  const out = new Map<K, Rect | null>();
  const taken = [...obstacles];
  for (const f of faces) {
    const r = nearestFree(rectAt(f.spot, size, area), area, taken);
    out.set(f.key, r);
    if (r) taken.push(r);
  }
  return out;
}

// ---- Focus's stage ----------------------------------------------------------

export interface FocusGeometry {
  // Where a face may be: clear of the header and footer bands and the sides.
  area: Rect;
  // What one placed face takes: a bubble and its name chip.
  box: { w: number; h: number };
  // The column of faces that were not dragged, and the thumbnails.
  column: Rect | null;
  thumbs: Rect | null;
  // Your own circle in the bottom-right corner (docs/95 D9): no face is
  // placed on it.
  self: Rect | null;
}

export interface FocusInput {
  width: number;
  height: number;
  bubble: number;
  side: 'left' | 'right';
  // Places in the column (its "+N" included), and thumbnails beside the stream.
  columnPlaces: number;
  thumbs: number;
  thumbWidth: number;
  thumbHeight: number;
  topBand: number;
  bottomBand: number;
  columnGap: number;
  // Your own circle: its size, and how far its box stands off the stage's
  // right and bottom edges. Absent where there is none.
  self?: { size: number; right: number; bottom: number };
}

export function focusGeometry(g: FocusInput): FocusGeometry {
  const area: Rect = {
    x: COLUMN_SIDE_PX,
    y: g.topBand,
    w: Math.max(0, g.width - 2 * COLUMN_SIDE_PX),
    h: Math.max(0, g.height - g.topBand - g.bottomBand),
  };
  const box = { w: g.bubble, h: g.bubble + NAME_CHIP_PX };
  let column: Rect | null = null;
  if (g.columnPlaces > 0) {
    // As the stylesheet draws it: centred on the stage's height, every
    // place one size (docs/95 D9).
    const h = g.columnPlaces * g.bubble + (g.columnPlaces - 1) * g.columnGap + NAME_CHIP_PX;
    const x = g.side === 'left' ? COLUMN_SIDE_PX : g.width - COLUMN_SIDE_PX - g.bubble;
    column = { x, y: (g.height - h) / 2, w: g.bubble, h };
  }
  let thumbs: Rect | null = null;
  if (g.thumbs > 0) {
    const x = g.side === 'left' ? g.width - STRIP_SIDE_PX - g.thumbWidth : STRIP_SIDE_PX;
    thumbs = { x, y: STRIP_TOP_PX, w: g.thumbWidth, h: g.thumbs * g.thumbHeight + (g.thumbs - 1) * STRIP_GAP_PX };
  }
  const self: Rect | null = g.self
    ? {
        x: g.width - g.self.right - g.self.size,
        y: g.height - g.self.bottom - g.self.size,
        w: g.self.size,
        h: g.self.size + NAME_CHIP_PX,
      }
    : null;
  return { area, box, column, thumbs, self };
}

// The column's places, top to bottom, for faces of these sizes: centred on
// the stage's height.
export function columnSlots(sizes: readonly number[], x: number, width: number, stageHeight: number, gap: number): Rect[] {
  const total = sizes.reduce((a, b) => a + b, 0) + Math.max(0, sizes.length - 1) * gap;
  let y = (stageHeight - total) / 2;
  return sizes.map((h) => {
    const r = { x, y, w: width, h };
    y += h + gap;
    return r;
  });
}
