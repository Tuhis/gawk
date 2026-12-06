// Several screens in a call (R91 CL13, docs/95 D8, §5.5; canvas boards S1 and
// S3): the screens share the top of the stage and the people who are not
// sharing are a row of tiles under them, down to the stage's bottom edge.
// Pure, like fitLayout.ts: the room view feeds it the stage's size and what
// Fit made of the screens, and draws the boxes that come back.
//
// The rules:
//   1. The faces' band is at least tall enough to hold your own circle
//      (SelfFace.tsx) above the call bar, so the circle never covers a
//      screen; never more than ROW_MAX_SHARE of the stage.
//   2. The screens are laid out by Fit in what is left above it, each at its
//      own shape, and moved up against the stage's top edge.
//   3. The band takes everything under the screens: where the screens are
//      limited by the stage's width it is taller than rule 1 asks.
//   4. The tiles fill the band edge to edge with a 2 px gap. One row, or more
//      where that shows each face larger and every row still has the height
//      for a name above the call bar and a "Listening" tag; a shorter last
//      row's tiles are wider, so no cell is empty.
//   5. A tile is never narrower than ROW_TILE_MIN_PX: past that the last
//      place is "+N", as in the circle column.
//
// Nothing here depends on who is speaking or on whether the controls are
// showing, so neither moves a thing (docs/95 OD6, OD7).

import { DEFAULT_GAP, type Rect } from '../fitLayout';
import { PHONE_TILE_GAP_PX, TOUCH_TARGET_PX } from './stagePeople';

// The narrowest a tile of the row gets.
export const ROW_TILE_MIN_PX = 200;
// The most of the stage's height rule 1 may ask for.
export const ROW_MAX_SHARE = 0.45;
// Between your circle's top and the band's.
export const ROW_SELF_AIR_PX = 8;
// What a tile row needs above the bottom chrome band: the name chip, air, and
// the tag in the top corner.
export const ROW_CHIPS_PX = 72;
// The picture a tile is judged by when choosing how many rows.
const PICTURE = 4 / 3;
// A tile's top corner where its "Listening" tag is drawn.
const TAG_ZONE_PX = 40;

// Rule 1. `selfTopPx` is how far your circle's top stands off the stage's
// bottom edge.
export function rowMinHeight(stageHeightPx: number, selfTopPx: number): number {
  if (!(stageHeightPx > 0)) return 0;
  return Math.max(0, Math.min(Math.round(selfTopPx + ROW_SELF_AIR_PX), Math.floor(stageHeightPx * ROW_MAX_SHARE)));
}

// Rule 2: the height Fit lays the screens out in.
export function screensBoxHeight(stageHeightPx: number, rowMinPx: number, gap = DEFAULT_GAP): number {
  return Math.max(0, stageHeightPx - rowMinPx - gap);
}

export interface RowCell extends Rect {
  // The stage's bottom edge is this tile's: its name steps above the call
  // bar and the footer.
  edgeBottom: boolean;
  // Your own circle stands over this tile's right side: this many px of it,
  // which the name chip and "+N" keep out of. 0 elsewhere.
  selfCut: number;
  // …and over its top right corner: the tag is drawn on the left.
  tagLeft: boolean;
}

export interface ScreensRow {
  // One box per screen, in the order given.
  screens: Rect[];
  // The faces' band: the stage's full width, down to its bottom edge.
  band: Rect;
  // One per place, row by row. With more people than places the last one is
  // "+N" (stagePeople.ts' splitOverflow).
  cells: RowCell[];
  // How many tiles each row holds.
  rows: number[];
}

export interface ScreensRowOptions {
  width: number;
  height: number;
  // The people who are not riding a screen (never you).
  people: number;
  // The least a tile row's height: the bottom chrome band plus ROW_CHIPS_PX.
  cellMinHeight: number;
  // Your own circle's box on the stage, its name chip included; null without
  // one.
  self: Rect | null;
  gap?: number;
}

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

// How the band's tiles are split into rows (rules 4 and 5).
export function rowSplit(people: number, widthPx: number, bandHeightPx: number, cellMinHeight: number, gap = DEFAULT_GAP): number[] {
  if (people <= 0 || !(widthPx > 0) || !(bandHeightPx > 0)) return [];
  const maxCols = Math.max(1, Math.floor((widthPx + gap) / (ROW_TILE_MIN_PX + gap)));
  let best: { rows: number[]; hidden: number; picture: number } | null = null;
  for (let r = 1; r <= people; r++) {
    const cellH = (bandHeightPx - gap * (r - 1)) / r;
    if (r > 1 && cellH < cellMinHeight) break;
    const places = Math.min(people, r * maxCols);
    if (places < r) break;
    const rows = Array.from({ length: r }, (_, i) => Math.floor(places / r) + (i < places % r ? 1 : 0));
    const tileW = (widthPx - gap * (rows[0] - 1)) / rows[0];
    const picture = Math.min(tileW, cellH * PICTURE);
    // With more people than places, one place is "+N".
    const hidden = people > places ? people - places + 1 : 0;
    // Fewer people behind "+N" first, then the larger picture; a tie keeps
    // the fewer rows.
    if (best === null || hidden < best.hidden || (hidden === best.hidden && picture > best.picture + 0.5)) {
      best = { rows, hidden, picture };
    }
  }
  return best?.rows ?? [];
}

// Rules 2 to 5, from the boxes Fit gave the screens in a stage
// screensBoxHeight tall. Null until the stage has been measured.
export function placeScreensRow(fitRects: readonly Rect[], opts: ScreensRowOptions): ScreensRow | null {
  const { width, height, people, cellMinHeight, self } = opts;
  const gap = opts.gap ?? DEFAULT_GAP;
  if (!(width > 0) || !(height > 0) || fitRects.length === 0) return null;
  const top = Math.min(...fitRects.map((r) => r.y));
  const screens = fitRects.map((r) => ({ ...r, y: r.y - top }));
  const bottom = Math.max(...screens.map((r) => r.y + r.h));
  const bandY = Math.min(height, Math.round(bottom + gap));
  const band: Rect = { x: 0, y: bandY, w: width, h: height - bandY };

  const rows = rowSplit(people, band.w, band.h, cellMinHeight, gap);
  const cells: RowCell[] = [];
  // Whole px edges, so no seam shows between two tiles.
  const edge = (from: number, size: number, n: number, i: number) => from + Math.round(((size + gap) * i) / n);
  rows.forEach((count, row) => {
    const y0 = edge(band.y, band.h, rows.length, row);
    const y1 = edge(band.y, band.h, rows.length, row + 1) - gap;
    for (let i = 0; i < count; i++) {
      const x0 = edge(0, band.w, count, i);
      const x1 = edge(0, band.w, count, i + 1) - gap;
      const rect: Rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      const under = self !== null && intersects(rect, self);
      cells.push({
        ...rect,
        edgeBottom: row === rows.length - 1,
        selfCut: under ? Math.max(0, Math.min(rect.w, Math.round(rect.x + rect.w - self.x))) : 0,
        tagLeft: under && self.y < rect.y + TAG_ZONE_PX,
      });
    }
  });
  return { screens, band, cells, rows };
}

// ---- A phone (canvas board S3) ----------------------------------------------

// A phone held upright shows one screen at a time under the header, tabs to
// switch under it, and the faces below (docs/95 §5.5). The most of the
// window's height the screen takes.
export const PHONE_SCREEN_MAX_SHARE = 0.4;
// Between the screen, the tabs, the hint and the faces.
export const PHONE_SCREENS_GAP_PX = PHONE_TILE_GAP_PX;
// The hint line under the tabs.
export const PHONE_HINT_PX = 18;

export interface PhoneScreens {
  // The one screen's box: the window's full width.
  screen: Rect;
  // The tabs' top edge, and the faces': both the window's width.
  tabsTop: number;
  facesTop: number;
  // What the faces have down to the call bar.
  facesHeight: number;
}

// `topPx` is the header's band, `bottomPx` what the call bar and the footer
// take off the bottom.
export function phoneScreensLayout(width: number, height: number, aspect: number, topPx: number, bottomPx: number): PhoneScreens | null {
  if (!(width > 0) || !(height > 0) || !(aspect > 0)) return null;
  const h = Math.round(Math.min(width / aspect, height * PHONE_SCREEN_MAX_SHARE));
  const screen: Rect = { x: 0, y: topPx, w: width, h };
  const tabsTop = screen.y + screen.h + PHONE_SCREENS_GAP_PX;
  const facesTop = tabsTop + TOUCH_TARGET_PX + PHONE_HINT_PX + PHONE_SCREENS_GAP_PX;
  return { screen, tabsTop, facesTop, facesHeight: Math.max(0, height - bottomPx - facesTop) };
}

// The screen a sideways swipe goes to: the next one for a swipe to the left,
// the one before for a swipe to the right, stopping at either end.
export function stepScreen(ids: readonly string[], current: string | null, step: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const at = current === null ? 0 : Math.max(0, ids.indexOf(current));
  return ids[Math.max(0, Math.min(ids.length - 1, at + step))];
}
