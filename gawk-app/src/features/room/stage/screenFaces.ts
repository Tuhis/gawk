// Several screens in a call, all of them shown (R91 CL13 as revised
// 2026-12-06, docs/95 OD17, D8, §5.5): Fit has the whole stage, and the
// people who are not sharing are circles, as beside one big screen. This
// says where those circles stand by default. Pure, like fitLayout.ts and
// faceSpots.ts: the room view feeds it the stage and the screens' boxes.
//
// "Faces go where the screen isn't" (the canvas' rule 5). Fit centres its
// block, so whatever the stage has spare is two equal bands beside the
// screens or above and under them. In order:
//   'side'   — a band beside the screens holds a circle: a column in it, on
//              the side the faces are kept on (the Focus column's side);
//   'top'    — the band above the screens does, under the header: a row;
//   'bottom' — the band under them does, above the call bar and the footer:
//              a row, short of your own circle;
//   'over'   — the screens fill the stage: the Focus column, on the stage's
//              edge. Its circles take the stretches of that edge no screen
//              reaches first, then stand over the video, kept off the
//              sharers' own faces and, while everyone still has a place,
//              off the screens' label chips.
//
// Nothing here reads who is speaking or whether the controls show, so
// neither moves a circle (docs/95 OD6, OD7).

import { COLUMN_SIDE_PX, FACE_GAP_PX, NAME_CHIP_PX, type Rect } from './faceSpots';

export type FacesWhere = 'side' | 'top' | 'bottom' | 'over';

// Between two circles of a row: a name chip is up to 2.5rem wider than its
// circle (stage.module.css' .name).
export const ROW_GAP_PX = 44;
// What a band needs beyond the circle to hold a column: air on both sides.
export const SIDE_AIR_PX = 12;

export interface ScreenFacesInput {
  width: number;
  height: number;
  // The screens' boxes on the stage (Fit's).
  screens: readonly Rect[];
  bubble: number;
  // Between two circles of a column (the name chip hangs in it).
  gap: number;
  // The header's band, and the footer's (or the lifted call bar's).
  topBand: number;
  bottomBand: number;
  side: 'left' | 'right';
  // Your own circle's box, its name chip included; null without one.
  self: Rect | null;
  // What a circle over the video keeps off ('over' only): the sharers' own
  // faces, and the screens' label chips, which fade with the controls and
  // are given up first when not everyone would have a place.
  sharers: readonly Rect[];
  labels: readonly Rect[];
  // How many circles want a place.
  people: number;
}

export interface ScreenFacesPlan {
  where: FacesWhere;
  // Along which the circles run.
  axis: 'x' | 'y';
  // The free stretches the circles are put in, in order. A column's group is
  // centred in its stretch; a row starts at its stretch's left.
  runs: Rect[];
  // How many circles each run holds, and all of them together ("+N" takes
  // one of these).
  perRun: number[];
  capacity: number;
  bubble: number;
  gap: number;
}

function along(len: number, size: number, gap: number, tail: number): number {
  return len >= size + tail ? Math.floor((len - tail + gap) / (size + gap)) : 0;
}

function plan(where: FacesWhere, axis: 'x' | 'y', runs: Rect[], g: ScreenFacesInput): ScreenFacesPlan {
  const gap = axis === 'y' ? g.gap : ROW_GAP_PX;
  const perRun = runs.map((r) => (axis === 'y' ? along(r.h, g.bubble, gap, NAME_CHIP_PX) : along(r.w, g.bubble, gap, 0)));
  return { where, axis, runs, perRun, capacity: perRun.reduce((a, b) => a + b, 0), bubble: g.bubble, gap };
}

// A column's lane between the bands, cut short above your own circle where
// the two would meet.
function lane(x: number, w: number, g: ScreenFacesInput): Rect {
  let bottom = g.height - g.bottomBand;
  if (g.self && x < g.self.x + g.self.w + FACE_GAP_PX && g.self.x < x + w + FACE_GAP_PX) bottom = Math.min(bottom, g.self.y - FACE_GAP_PX);
  return { x, y: g.topBand, w, h: Math.max(0, bottom - g.topBand) };
}

// The lane less what is blocked in it, top to bottom.
function freeRuns(l: Rect, blocked: readonly Rect[]): Rect[] {
  const cuts = blocked
    .filter((b) => b.x < l.x + l.w + FACE_GAP_PX && l.x < b.x + b.w + FACE_GAP_PX)
    .map((b) => [b.y - FACE_GAP_PX, b.y + b.h + FACE_GAP_PX] as const)
    .sort((a, b) => a[0] - b[0]);
  const runs: Rect[] = [];
  let y = l.y;
  const end = l.y + l.h;
  for (const [from, to] of cuts) {
    if (from > y) runs.push({ x: l.x, y, w: l.w, h: Math.min(from, end) - y });
    y = Math.max(y, to);
    if (y >= end) break;
  }
  if (y < end) runs.push({ x: l.x, y, w: l.w, h: end - y });
  return runs.filter((r) => r.h > 0);
}

// Where the circles stand. Null until the stage has been measured.
export function screenFacesPlan(g: ScreenFacesInput): ScreenFacesPlan | null {
  if (!(g.width > 0) || !(g.height > 0) || g.screens.length === 0) return null;
  const minX = Math.min(...g.screens.map((r) => r.x));
  const maxX = Math.max(...g.screens.map((r) => r.x + r.w));
  const minY = Math.min(...g.screens.map((r) => r.y));
  const maxY = Math.max(...g.screens.map((r) => r.y + r.h));
  const chipped = g.bubble + NAME_CHIP_PX;

  // Beside the screens.
  const band = g.side === 'left' ? { x: 0, w: minX } : { x: maxX, w: g.width - maxX };
  if (band.w >= g.bubble + 2 * SIDE_AIR_PX) {
    const p = plan('side', 'y', [lane(band.x + (band.w - g.bubble) / 2, g.bubble, g)], g);
    if (p.capacity > 0) return p;
  }
  // Above them, under the header.
  const top: Rect = { x: COLUMN_SIDE_PX, y: g.topBand, w: g.width - 2 * COLUMN_SIDE_PX, h: minY - FACE_GAP_PX - g.topBand };
  if (top.h >= chipped) {
    const p = plan('top', 'x', [top], g);
    if (p.capacity > 0) return p;
  }
  // Under them, above the bar, short of your own circle.
  const right = g.self ? g.self.x - FACE_GAP_PX : g.width - COLUMN_SIDE_PX;
  const bottom: Rect = { x: COLUMN_SIDE_PX, y: maxY + FACE_GAP_PX, w: right - COLUMN_SIDE_PX, h: g.height - g.bottomBand - maxY - FACE_GAP_PX };
  if (bottom.h >= chipped) {
    const p = plan('bottom', 'x', [bottom], g);
    if (p.capacity > 0) return p;
  }
  // Over the video: the Focus column's own place.
  const x = g.side === 'left' ? COLUMN_SIDE_PX : g.width - COLUMN_SIDE_PX - g.bubble;
  const whole = lane(x, g.bubble, g);
  // First the stretches of that edge no screen reaches (a corner beside a
  // screen that is not as tall as its neighbours), then the ones over video.
  const off = freeRuns(whole, g.screens);
  const keeping = (blocked: readonly Rect[]) => plan('over', 'y', [...off, ...freeRuns(whole, [...blocked, ...off])], g);
  // Off everything while everyone has a place; else off the sharers' faces
  // only; a stage too crowded even for that still shows its faces.
  const tiers = [keeping([...g.sharers, ...g.labels]), keeping(g.sharers), plan('over', 'y', [whole], g)];
  return tiers.find((t) => t.capacity >= g.people) ?? tiers.reduce((best, t) => (t.capacity > best.capacity ? t : best));
}

// The boxes of `count` circles (never more than the plan holds), in order.
export function screenFaceSlots(p: ScreenFacesPlan, count: number): Rect[] {
  const out: Rect[] = [];
  let left = Math.max(0, Math.min(count, p.capacity));
  p.runs.forEach((run, i) => {
    const n = Math.min(left, p.perRun[i]);
    left -= n;
    if (n === 0) return;
    if (p.axis === 'y') {
      const total = n * p.bubble + (n - 1) * p.gap + NAME_CHIP_PX;
      const y0 = run.y + (run.h - total) / 2;
      for (let k = 0; k < n; k++) out.push({ x: run.x + (run.w - p.bubble) / 2, y: y0 + k * (p.bubble + p.gap), w: p.bubble, h: p.bubble });
    } else {
      const y = run.y + (run.h - p.bubble - NAME_CHIP_PX) / 2;
      for (let k = 0; k < n; k++) out.push({ x: run.x + k * (p.bubble + p.gap), y, w: p.bubble, h: p.bubble });
    }
  });
  return out;
}

// ---- What a circle over the video keeps off ---------------------------------

// A screen's label chips: its number, its name, its volume, in its top left
// corner (room.module.css' .tileHead), below the header on a screen that
// starts under it.
export const LABEL_WIDTH_PX = 260;
export const LABEL_HEIGHT_PX = 32;
export const LABEL_INSET_PX = 10;

export function labelBox(screen: Rect, topBand: number): Rect {
  return { x: screen.x + LABEL_INSET_PX, y: Math.max(screen.y + LABEL_INSET_PX, topBand), w: Math.min(LABEL_WIDTH_PX, screen.w - 2 * LABEL_INSET_PX), h: LABEL_HEIGHT_PX };
}

// ---- A sharer's face on their own screen (docs/95 OD19) ----------------------

// The picture of a stream of that shape (width / height) in a cell: as large
// as the cell holds, centred. A Fit tile is its picture; a big screen and a
// phone's one screen may be letterboxed.
export function pictureRect(cell: Rect, aspect: number): Rect {
  if (!(aspect > 0) || !(cell.w > 0) || !(cell.h > 0)) return cell;
  const w = Math.min(cell.w, cell.h * aspect);
  const h = w / aspect;
  return { x: cell.x + (cell.w - w) / 2, y: cell.y + (cell.h - h) / 2, w, h };
}

// A face area narrower than this has no room for the label chips and the
// face side by side: the face stands this far lower, under the label.
export const FACE_NARROW_PX = 350;
export const FACE_DROP_PX = 40;

export interface SharerFaceOptions {
  // The header's band: a face on a picture that starts under it stands below
  // it, always (the header fades, the face does not, and nothing moves).
  topBand: number;
  // The face's right edge goes no further right than this (the big screen's
  // thumbnails). Absent: the picture's own edge.
  right?: number;
  // The label is on the right too (the big screen, faces kept right): the
  // face stands under it.
  drop?: boolean;
}

// Where a sharer's face starts: the top right of its screen's picture, 10 px
// in (room.module.css' .tileFace and stage.module.css' .tileSpot are the
// same rule in CSS).
export function sharerFaceBox(picture: Rect, facePx: number, opts: SharerFaceOptions): Rect {
  const narrow = picture.w - 2 * LABEL_INSET_PX < FACE_NARROW_PX;
  const right = Math.min(picture.x + picture.w - LABEL_INSET_PX, opts.right ?? Number.POSITIVE_INFINITY);
  const top = Math.max(picture.y, opts.topBand) + LABEL_INSET_PX + (narrow || opts.drop ? FACE_DROP_PX : 0);
  return { x: right - facePx, y: top, w: facePx, h: facePx };
}
