// R91 CL13 as revised 2026-12-06 (docs/95 OD17, D8, §5.5): several screens,
// all shown. Fit has the whole stage; the people who are not sharing are
// circles where the screens leave room.

import { describe, expect, it } from 'vitest';
import { fitLayout, type Rect } from '../fitLayout';
import { COLUMN_SIDE_PX, FACE_GAP_PX, NAME_CHIP_PX } from './faceSpots';
import {
  FACE_DROP_PX,
  FACE_NARROW_PX,
  ROW_GAP_PX,
  labelBox,
  pictureRect,
  screenFaceSlots,
  screenFacesPlan,
  sharerFaceBox,
  type ScreenFacesInput,
} from './screenFaces';
import {
  BUBBLE_PX,
  COLUMN_BOTTOM_PX,
  COLUMN_GAP_PX,
  COLUMN_TOP_PX,
  LIFTED_CHROME_BOTTOM,
  SELF_CHIP_CLEAR_PX,
  SELF_SIDE_PX,
  callBarLifted,
  focusBubbleSize,
  tileFacePx,
} from './stagePeople';

const W16_9 = 16 / 9;
const REM = 16;

// A stage as the room view sets it up.
function stage(width: number, height: number, aspects: number[], over: Partial<ScreenFacesInput> = {}) {
  const lifted = callBarLifted(width, true);
  const chromeBottom = lifted ? LIFTED_CHROME_BOTTOM.rem * REM + LIFTED_CHROME_BOTTOM.px : 4 * REM;
  const bottomBand = lifted ? chromeBottom : COLUMN_BOTTOM_PX;
  const selfBottom = bottomBand + SELF_CHIP_CLEAR_PX;
  const screens = fitLayout(aspects, width, height).rects;
  const self: Rect = { x: width - SELF_SIDE_PX - BUBBLE_PX, y: height - selfBottom - BUBBLE_PX, w: BUBBLE_PX, h: BUBBLE_PX + SELF_CHIP_CLEAR_PX };
  const input: ScreenFacesInput = {
    width,
    height,
    screens,
    bubble: focusBubbleSize(height),
    gap: COLUMN_GAP_PX,
    topBand: COLUMN_TOP_PX,
    bottomBand,
    side: 'left',
    self,
    sharers: screens.map((r) => sharerFaceBox(r, tileFacePx(r.w, r.h), { topBand: COLUMN_TOP_PX })),
    labels: screens.map((r) => labelBox(r, COLUMN_TOP_PX)),
    people: 2,
    ...over,
  };
  return { input, plan: screenFacesPlan(input)!, screens, self };
}

const hit = (a: Rect, b: Rect) => a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01;
const chipped = (r: Rect): Rect => ({ ...r, h: r.h + NAME_CHIP_PX });

describe('Fit has the whole stage', () => {
  it('1280×800: two 16:9 screens are stacked over the full height, with a band on either side', () => {
    const { screens } = stage(1280, 800, [W16_9, W16_9]);
    expect(Math.min(...screens.map((r) => r.y))).toBeCloseTo(0, 5);
    expect(Math.max(...screens.map((r) => r.y + r.h))).toBeCloseTo(800, 5);
    const left = Math.min(...screens.map((r) => r.x));
    expect(left).toBeGreaterThan(200);
    expect(left).toBeCloseTo(1280 - Math.max(...screens.map((r) => r.x + r.w)), 3);
  });

  it('1920×1080: two 16:9 screens are side by side over the full width, with a band above and under: the circles are a row above', () => {
    const { screens, plan } = stage(1920, 1080, [W16_9, W16_9]);
    expect(Math.min(...screens.map((r) => r.x))).toBeCloseTo(0, 5);
    expect(Math.max(...screens.map((r) => r.x + r.w))).toBeCloseTo(1920, 5);
    expect(Math.min(...screens.map((r) => r.y))).toBeGreaterThan(200);
    expect(plan.where).toBe('top');
  });
});

describe('where the circles stand', () => {
  it('1280×800, two screens: a column in the band on the left, centred in it and between the header and the bar', () => {
    const { plan, screens, input } = stage(1280, 800, [W16_9, W16_9]);
    expect(plan.where).toBe('side');
    const left = Math.min(...screens.map((r) => r.x));
    const slots = screenFaceSlots(plan, 4);
    expect(slots).toHaveLength(4);
    for (const s of slots) {
      expect(s.x).toBeCloseTo((left - input.bubble) / 2, 5);
      expect(s.w).toBe(input.bubble);
      expect(screens.some((r) => hit(r, chipped(s)))).toBe(false);
    }
    expect(slots[1].y - slots[0].y).toBe(input.bubble + COLUMN_GAP_PX);
    const mid = (slots[0].y + slots[3].y + slots[3].h + NAME_CHIP_PX) / 2;
    expect(mid).toBeCloseTo((COLUMN_TOP_PX + 800 - input.bottomBand) / 2, 5);
  });

  it('…and in the right band when the faces are kept on the right, above your circle', () => {
    const { plan, screens, self } = stage(1280, 800, [W16_9, W16_9], { side: 'right' });
    expect(plan.where).toBe('side');
    const right = Math.max(...screens.map((r) => r.x + r.w));
    const slots = screenFaceSlots(plan, plan.capacity);
    expect(slots.length).toBeGreaterThan(0);
    for (const s of slots) {
      expect(s.x).toBeGreaterThanOrEqual(right);
      expect(s.y + s.h + NAME_CHIP_PX).toBeLessThanOrEqual(self.y - FACE_GAP_PX + 0.01);
    }
  });

  it('screens that fill the width with room above them: a row there, under the header', () => {
    const screens: Rect[] = [
      { x: 0, y: 220, w: 639, h: 359 },
      { x: 641, y: 220, w: 639, h: 359 },
    ];
    const plan = screenFacesPlan({ width: 1280, height: 800, screens, bubble: 84, gap: 22, topBand: 72, bottomBand: 136, side: 'left', self: null, sharers: [], labels: [], people: 4 })!;
    expect(plan.where).toBe('top');
    const slots = screenFaceSlots(plan, 4);
    expect(slots).toHaveLength(4);
    for (const s of slots) {
      expect(s.y).toBeGreaterThanOrEqual(72);
      expect(s.y + s.h + NAME_CHIP_PX).toBeLessThanOrEqual(220 - FACE_GAP_PX + 0.01);
    }
    expect(slots[0].x).toBe(COLUMN_SIDE_PX);
    expect(slots[1].x - slots[0].x).toBe(84 + ROW_GAP_PX);
  });

  it('a stage whose top band the header fills uses the band under the screens, short of your circle', () => {
    const screens: Rect[] = [
      { x: 0, y: 100, w: 800, h: 400 },
      { x: 802, y: 100, w: 798, h: 400 },
    ];
    const self: Rect = { x: 1500, y: 708, w: 84, h: 96 };
    const plan = screenFacesPlan({ width: 1600, height: 900, screens, bubble: 84, gap: 22, topBand: 72, bottomBand: 96, side: 'left', self, sharers: [], labels: [], people: 4 })!;
    expect(plan.where).toBe('bottom');
    const slots = screenFaceSlots(plan, plan.capacity);
    for (const s of slots) {
      expect(s.y).toBeGreaterThanOrEqual(500 + FACE_GAP_PX);
      expect(s.y + s.h + NAME_CHIP_PX).toBeLessThanOrEqual(900 - 96);
      expect(s.x + s.w).toBeLessThanOrEqual(self.x - FACE_GAP_PX);
    }
  });

  it('1920×1080, four 16:9 screens fill the stage: the Focus column’s edge, over the video, off every label and sharer’s face', () => {
    const { plan, input } = stage(1920, 1080, [W16_9, W16_9, W16_9, W16_9]);
    expect(plan.where).toBe('over');
    expect(plan.runs.length).toBeGreaterThan(1);
    const slots = screenFaceSlots(plan, plan.capacity);
    expect(slots.length).toBeGreaterThanOrEqual(4);
    for (const s of slots) {
      expect(s.x).toBe(COLUMN_SIDE_PX);
      expect(s.y).toBeGreaterThanOrEqual(COLUMN_TOP_PX);
      expect(s.y + s.h + NAME_CHIP_PX).toBeLessThanOrEqual(1080 - input.bottomBand + 0.01);
      for (const b of [...input.sharers, ...input.labels]) expect(hit(chipped(s), b)).toBe(false);
    }
    slots.forEach((s, i) => slots.slice(i + 1).forEach((t) => expect(hit(chipped(s), t)).toBe(false)));
  });

  it('1920×1080, three screens: the corners beside the large one are taken before any place over the video', () => {
    const { plan, screens } = stage(1920, 1080, [W16_9, W16_9, W16_9]);
    expect(plan.where).toBe('over');
    const big = screens[0];
    expect(big.y).toBeGreaterThan(200);
    const slots = screenFaceSlots(plan, plan.capacity);
    const offVideo = slots.filter((s) => !screens.some((r) => hit(r, chipped(s))));
    expect(offVideo.length).toBeGreaterThanOrEqual(2);
    // …and they are the first places.
    expect(slots.slice(0, offVideo.length)).toEqual(offVideo);
  });

  it('over the video with nothing to keep off, it is the Focus column: centred on the lane', () => {
    const { plan, input } = stage(1920, 1080, [W16_9, W16_9, W16_9, W16_9], { sharers: [], labels: [] });
    expect(plan.runs).toHaveLength(1);
    const slots = screenFaceSlots(plan, 3);
    const total = 3 * input.bubble + 2 * COLUMN_GAP_PX + NAME_CHIP_PX;
    expect(slots[0].y).toBeCloseTo(COLUMN_TOP_PX + (1080 - COLUMN_TOP_PX - input.bottomBand - total) / 2, 5);
  });

  it('900×700, four screens: two people keep off labels and faces; with more, the labels are given up before anyone is behind "+N"', () => {
    const two = stage(900, 700, [W16_9, W16_9, W16_9, W16_9], { people: 1 });
    const strict = two.plan.capacity;
    for (const s of screenFaceSlots(two.plan, strict)) for (const b of [...two.input.sharers, ...two.input.labels]) expect(hit(chipped(s), b)).toBe(false);
    const more = stage(900, 700, [W16_9, W16_9, W16_9, W16_9], { people: strict + 1 });
    expect(more.plan.capacity).toBeGreaterThan(strict);
    for (const s of screenFaceSlots(more.plan, more.plan.capacity)) for (const b of more.input.sharers) expect(hit(chipped(s), b)).toBe(false);
  });

  it('a stage too crowded to keep off anything still has places', () => {
    const { plan } = stage(1920, 1080, [W16_9, W16_9, W16_9, W16_9], { sharers: [{ x: 0, y: 0, w: 400, h: 1080 }] });
    expect(plan.where).toBe('over');
    expect(plan.capacity).toBeGreaterThan(0);
  });

  it('unmeasured, or no screens: no plan', () => {
    expect(screenFacesPlan({ width: 0, height: 0, screens: [{ x: 0, y: 0, w: 0, h: 0 }], bubble: 84, gap: 22, topBand: 72, bottomBand: 96, side: 'left', self: null, sharers: [], labels: [], people: 4 })).toBeNull();
    expect(screenFacesPlan({ width: 1280, height: 800, screens: [], bubble: 84, gap: 22, topBand: 72, bottomBand: 96, side: 'left', self: null, sharers: [], labels: [], people: 4 })).toBeNull();
  });
});

describe.each([
  ['1280×800', 1280, 800],
  ['1920×1080', 1920, 1080],
  ['a narrow desktop, 900×700', 900, 700],
  ['beside the People panel, 940×800', 940, 800],
])('%s', (_name, width, height) => {
  describe.each([
    ['two screens', [W16_9, W16_9]],
    ['three screens', [W16_9, W16_9, W16_9]],
    ['four screens', [W16_9, W16_9, W16_9, W16_9]],
    ['two screens of different shapes', [W16_9, 4 / 3]],
    ['an ultrawide and a portrait one', [21 / 9, 9 / 16, W16_9]],
  ])('%s', (_screens, aspects) => {
    it.each([1, 2, 3, 4, 5, 6, 7, 8])('%i people', (people) => {
      const { plan, screens, self, input } = stage(width, height, aspects, { people });
      expect(plan.capacity).toBeGreaterThan(0);
      const strict = screenFacesPlan({ ...input, people: 0 })!;
      // "+N" takes a place when not everyone has one.
      const shown = Math.min(people, plan.capacity);
      const slots = screenFaceSlots(plan, shown);
      expect(slots).toHaveLength(shown);
      slots.forEach((s, i) => {
        const box = chipped(s);
        // On the stage, between the header and the bar, off your circle.
        expect(s.x).toBeGreaterThanOrEqual(0);
        expect(s.x + s.w).toBeLessThanOrEqual(width);
        expect(s.y).toBeGreaterThanOrEqual(COLUMN_TOP_PX - 0.01);
        expect(box.y + box.h).toBeLessThanOrEqual(height - input.bottomBand + 0.01);
        expect(hit(box, self)).toBe(false);
        // Off the others.
        for (const t of slots.slice(i + 1)) expect(hit(box, chipped(t))).toBe(false);
        // Off the video wherever the stage has a band for it; over it, off
        // the labels and the sharers' faces while everyone has a place.
        if (plan.where !== 'over') expect(screens.some((r) => hit(r, box))).toBe(false);
        else if (strict.capacity >= people) for (const b of [...input.sharers, ...input.labels]) expect(hit(b, box)).toBe(false);
      });
      // The same places whoever speaks: the plan has no such input.
      expect(screenFaceSlots(screenFacesPlan(input)!, shown)).toEqual(slots);
    });
  });
});

describe('what a circle over the video keeps off', () => {
  it('a screen’s label is in its top left, below the header on a screen that starts under it', () => {
    expect(labelBox({ x: 100, y: 0, w: 600, h: 300 }, 72)).toEqual({ x: 110, y: 72, w: 260, h: 32 });
    expect(labelBox({ x: 100, y: 300, w: 200, h: 300 }, 72)).toEqual({ x: 110, y: 310, w: 180, h: 32 });
  });

  it('a sharer’s face starts in the top right of its screen’s picture, 10 px in', () => {
    expect(sharerFaceBox({ x: 961, y: 541, w: 958, h: 539 }, 108, { topBand: 72 })).toEqual({ x: 1919 - 10 - 108, y: 551, w: 108, h: 108 });
  });

  it('…below the header on a picture that starts under it, always', () => {
    expect(sharerFaceBox({ x: 961, y: 0, w: 958, h: 539 }, 108, { topBand: 72 })).toEqual({ x: 1801, y: 82, w: 108, h: 108 });
    expect(sharerFaceBox({ x: 641, y: 40, w: 639, h: 359 }, 72, { topBand: 72 }).y).toBe(82);
  });

  it('…under the label on a screen too narrow for the label and the face side by side', () => {
    const wide = sharerFaceBox({ x: 0, y: 200, w: FACE_NARROW_PX + 20, h: 600 }, 72, { topBand: 72 });
    const narrow = sharerFaceBox({ x: 0, y: 200, w: FACE_NARROW_PX + 19, h: 600 }, 72, { topBand: 72 });
    expect(wide.y).toBe(210);
    expect(narrow.y).toBe(210 + FACE_DROP_PX);
    // The label (top left) and the face (top right) never touch.
    for (const w of [200, 300, 369, 370, 500, 709]) {
      const screen = { x: 100, y: 200, w, h: 600 };
      const face = sharerFaceBox(screen, 72, { topBand: 72 });
      expect(hit(labelBox(screen, 72), face), `${w} px`).toBe(false);
    }
  });

  it('a big screen: the top right of its letterboxed picture, beside the thumbnails, and under the label when that is on the right', () => {
    // A 4:3 stream big on 1280×800: its picture is 1067 px wide, centred.
    const picture = pictureRect({ x: 0, y: 0, w: 1280, h: 800 }, 4 / 3);
    expect([picture.x, picture.y, picture.w, picture.h].map(Math.round)).toEqual([107, 0, 1067, 800]);
    const alone = sharerFaceBox(picture, 144, { topBand: 72 });
    expect(Math.round(alone.x + alone.w)).toBe(1173 - 10);
    expect(alone.y).toBe(82);
    // Thumbnails 216 px wide, 16 px off the right edge, and 12 px of air.
    const beside = sharerFaceBox(picture, 144, { topBand: 72, right: 1280 - 16 - 216 - 12 });
    expect(beside.x + beside.w).toBe(1036);
    expect(sharerFaceBox(picture, 144, { topBand: 72, drop: true }).y).toBe(82 + FACE_DROP_PX);
    // A 21:9 stream is letterboxed above and under: the face is on the picture.
    const wide = pictureRect({ x: 0, y: 0, w: 1280, h: 800 }, 21 / 9);
    expect(sharerFaceBox(wide, 100, { topBand: 72 }).y).toBeCloseTo(wide.y + 10, 5);
    expect(wide.y).toBeGreaterThan(72);
    // Unmeasured, or no shape: the cell itself.
    expect(pictureRect({ x: 0, y: 0, w: 0, h: 0 }, 16 / 9)).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });
});
