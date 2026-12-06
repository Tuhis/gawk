// R91 CL13 (docs/95 D8, §5.5): several screens with the faces as a row of
// tiles under them. The geometry, for every stage the acceptance criteria
// name.

import { describe, expect, it } from 'vitest';
import { DEFAULT_GAP, fitLayout, type Rect } from '../fitLayout';
import {
  PHONE_SCREEN_MAX_SHARE,
  ROW_CHIPS_PX,
  ROW_MAX_SHARE,
  ROW_SELF_AIR_PX,
  ROW_TILE_MIN_PX,
  phoneScreensLayout,
  placeScreensRow,
  rowMinHeight,
  rowSplit,
  screensBoxHeight,
  stepScreen,
} from './screensRow';
import { BUBBLE_PX, COLUMN_BOTTOM_PX, LIFTED_CHROME_BOTTOM, SELF_CHIP_CLEAR_PX, SELF_SIDE_PX, callBarLifted, phoneTileCapacity } from './stagePeople';

const W16_9 = 16 / 9;
const REM = 16;

// A stage as the room view sets it up: where the call bar is, your circle
// above it, and Fit in what the band leaves.
function stage(width: number, height: number, aspects: number[], people: number) {
  const lifted = callBarLifted(width, true);
  const chromeBottom = lifted ? LIFTED_CHROME_BOTTOM.rem * REM + LIFTED_CHROME_BOTTOM.px : 4 * REM;
  const selfBottom = (lifted ? chromeBottom : COLUMN_BOTTOM_PX) + SELF_CHIP_CLEAR_PX;
  const selfTop = selfBottom + BUBBLE_PX;
  const rowMin = rowMinHeight(height, selfTop);
  const fit = fitLayout(aspects, width, screensBoxHeight(height, rowMin));
  const self: Rect = {
    x: width - SELF_SIDE_PX - BUBBLE_PX - 8,
    y: height - selfTop,
    w: BUBBLE_PX + 8 + SELF_SIDE_PX,
    h: BUBBLE_PX + 12,
  };
  const row = placeScreensRow(fit.rects, { width, height, people, cellMinHeight: chromeBottom + ROW_CHIPS_PX, self })!;
  return { row, rowMin, self, selfTop, chromeBottom };
}

const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01;

const STAGES: [string, number, number][] = [
  ['1280×800', 1280, 800],
  ['1920×1080', 1920, 1080],
  ['a narrow desktop, 900×700', 900, 700],
  ['beside the People panel, 940×800', 940, 800],
];
const SCREENS: [string, number[]][] = [
  ['two screens', [W16_9, W16_9]],
  ['three screens', [W16_9, W16_9, W16_9]],
  ['four screens', [W16_9, W16_9, W16_9, W16_9]],
  ['two screens of different shapes', [W16_9, 4 / 3]],
  ['an ultrawide and a portrait one', [21 / 9, 9 / 16, W16_9]],
];

describe('the canvas board S1: 1280×800, two 16:9 screens, three people', () => {
  const { row } = stage(1280, 800, [W16_9, W16_9], 3);

  it('the screens sit side by side against the top edge, each 16:9', () => {
    expect(row.screens.map((r) => [Math.round(r.x), Math.round(r.y), Math.round(r.w), Math.round(r.h)])).toEqual([
      [0, 0, 639, 359],
      [641, 0, 639, 359],
    ]);
  });

  it('the faces are one row of three tiles from the screens down to the bottom edge', () => {
    expect(row.rows).toEqual([3]);
    expect(row.band).toEqual({ x: 0, y: 361, w: 1280, h: 439 });
    expect(row.cells.map((c) => [c.x, c.y, c.w, c.h])).toEqual([
      [0, 361, 425, 439],
      [427, 361, 426, 439],
      [855, 361, 425, 439],
    ]);
    expect(row.cells.every((c) => c.edgeBottom)).toBe(true);
  });

  it('your circle stands over the last tile only, under its tag', () => {
    expect(row.cells.map((c) => c.selfCut > 0)).toEqual([false, false, true]);
    expect(row.cells[2].selfCut).toBe(BUBBLE_PX + SELF_SIDE_PX + 8);
    expect(row.cells[2].tagLeft).toBe(false);
  });
});

describe.each(STAGES)('%s', (_name, width, height) => {
  describe.each(SCREENS)('%s', (_screens, aspects) => {
    it.each([1, 2, 3, 4, 5, 6, 7, 8])('%i people', (people) => {
      const { row, rowMin, self } = stage(width, height, aspects, people);

      // The screens: on the stage, above the band, apart, each its own shape,
      // against the top edge.
      expect(row.screens).toHaveLength(aspects.length);
      expect(Math.min(...row.screens.map((r) => r.y))).toBeCloseTo(0, 5);
      row.screens.forEach((r, i) => {
        expect(r.x).toBeGreaterThanOrEqual(-0.01);
        expect(r.x + r.w).toBeLessThanOrEqual(width + 0.01);
        expect(r.y + r.h).toBeLessThanOrEqual(row.band.y - DEFAULT_GAP + 0.51);
        expect(r.w / r.h).toBeCloseTo(aspects[i], 1);
        for (const other of row.screens.slice(i + 1)) expect(overlap(r, other)).toBe(false);
      });

      // The band: the full width, down to the bottom edge, with no dead band
      // between it and the screens, and tall enough for your circle.
      expect(row.band.x).toBe(0);
      expect(row.band.w).toBe(width);
      expect(row.band.y + row.band.h).toBe(height);
      expect(row.band.h).toBeGreaterThanOrEqual(rowMin);
      const screensBottom = Math.max(...row.screens.map((r) => r.y + r.h));
      expect(row.band.y - screensBottom).toBeGreaterThan(DEFAULT_GAP - 0.51);
      expect(row.band.y - screensBottom).toBeLessThan(DEFAULT_GAP + 0.51);
      // Your circle is inside the band: it covers no screen.
      expect(self.y).toBeGreaterThanOrEqual(row.band.y + ROW_SELF_AIR_PX - 0.5);
      for (const r of row.screens) expect(overlap(r, self)).toBe(false);

      // The tiles: every row runs edge to edge with 2 px gaps, the rows fill
      // the band, and nobody is narrower than the least.
      expect(row.rows.reduce((a, b) => a + b, 0)).toBe(row.cells.length);
      expect(row.cells.length).toBeLessThanOrEqual(people);
      expect(row.cells.length).toBeGreaterThan(0);
      let at = 0;
      let y = row.band.y;
      row.rows.forEach((count, r) => {
        const cells = row.cells.slice(at, at + count);
        at += count;
        expect(cells[0].x).toBe(0);
        expect(cells[count - 1].x + cells[count - 1].w).toBe(width);
        cells.forEach((c, i) => {
          expect(c.y).toBe(y);
          expect(c.h).toBe(cells[0].h);
          expect(c.w).toBeGreaterThanOrEqual(Math.min(ROW_TILE_MIN_PX, width) - 1);
          if (i > 0) expect(c.x - (cells[i - 1].x + cells[i - 1].w)).toBe(DEFAULT_GAP);
          expect(c.edgeBottom).toBe(r === row.rows.length - 1);
        });
        y += cells[0].h + DEFAULT_GAP;
      });
      expect(y - DEFAULT_GAP).toBe(height);
      // A place is given up only where the width has no room for another.
      if (row.cells.length < people) {
        const widest = Math.max(...row.rows);
        expect((width - DEFAULT_GAP * widest) / (widest + 1)).toBeLessThan(ROW_TILE_MIN_PX);
      }
    });
  });
});

describe('the band', () => {
  it('is as tall as your circle above the bar asks, and never over its share of the stage', () => {
    expect(rowMinHeight(800, 232)).toBe(232 + ROW_SELF_AIR_PX);
    expect(rowMinHeight(400, 232)).toBe(Math.floor(400 * ROW_MAX_SHARE));
    expect(rowMinHeight(0, 232)).toBe(0);
    expect(screensBoxHeight(800, 240)).toBe(800 - 240 - DEFAULT_GAP);
  });

  it('is exactly that tall where the screens are limited by the height', () => {
    const { row, rowMin } = stage(1280, 800, [W16_9, W16_9, W16_9, W16_9], 2);
    expect(row.band.h).toBe(rowMin);
  });

  it('is unmeasured until the stage is', () => {
    expect(placeScreensRow([], { width: 1280, height: 800, people: 2, cellMinHeight: 136, self: null })).toBeNull();
    expect(placeScreensRow([{ x: 0, y: 0, w: 0, h: 0 }], { width: 0, height: 0, people: 2, cellMinHeight: 136, self: null })).toBeNull();
  });
});

describe('the rows of tiles', () => {
  it('one row while that shows each face largest', () => {
    expect(rowSplit(3, 1280, 439, 208)).toEqual([3]);
    expect(rowSplit(4, 1280, 439, 208)).toEqual([4]);
  });

  it('two where the band has the height and a row would make slivers; the shorter row is the last', () => {
    expect(rowSplit(5, 1280, 439, 208)).toEqual([3, 2]);
    expect(rowSplit(8, 1280, 439, 208)).toEqual([4, 4]);
  });

  it('never two where a row would have no height for a name above the bar and a tag', () => {
    expect(rowSplit(8, 1920, 400, 208)).toEqual([8]);
  });

  it('past the least width the last place is "+N"', () => {
    // 1280 px holds six tiles of 200 px: eight people are five and "+3".
    expect(rowSplit(8, 1280, 240, 208)).toEqual([6]);
    expect(rowSplit(6, 1280, 240, 208)).toEqual([6]);
    // …unless a second row has the height.
    expect(rowSplit(8, 900, 439, 208)).toEqual([4, 4]);
    expect(rowSplit(12, 900, 439, 208)).toEqual([4, 4]);
  });

  it('nobody, or no stage: no tiles', () => {
    expect(rowSplit(0, 1280, 439, 208)).toEqual([]);
    expect(rowSplit(3, 0, 0, 208)).toEqual([]);
  });
});

describe('your circle over the row', () => {
  it('in a band at its least height it reaches the last tile’s tag corner: the tag is drawn on the left', () => {
    const { row } = stage(1280, 800, [W16_9, W16_9, W16_9, W16_9], 6);
    const last = row.cells[row.cells.length - 1];
    expect(last.selfCut).toBeGreaterThan(0);
    expect(last.tagLeft).toBe(true);
    expect(row.cells.slice(0, -1).every((c) => c.selfCut === 0 && !c.tagLeft)).toBe(true);
    // The name and "+N" keep what is left of the tile.
    expect(last.w - last.selfCut).toBeGreaterThanOrEqual(ROW_TILE_MIN_PX - (BUBBLE_PX + SELF_SIDE_PX + 8) - 1);
  });

  it('without one, no tile gives anything up', () => {
    const fit = fitLayout([W16_9, W16_9], 1280, 558);
    const row = placeScreensRow(fit.rects, { width: 1280, height: 800, people: 3, cellMinHeight: 136, self: null })!;
    expect(row.cells.every((c) => c.selfCut === 0 && !c.tagLeft)).toBe(true);
  });
});

describe('a phone (canvas board S3)', () => {
  it('390×844: the screen under the header at its own shape, the tabs, then the faces down to the bar', () => {
    const l = phoneScreensLayout(390, 844, W16_9, 56, 132)!;
    expect(l.screen).toEqual({ x: 0, y: 56, w: 390, h: 219 });
    expect(l.tabsTop).toBe(56 + 219 + 8);
    expect(l.facesTop).toBe(l.tabsTop + 44 + 18 + 8);
    expect(l.facesTop + l.facesHeight).toBe(844 - 132);
    // Two rows of two tiles, as the board draws.
    expect(phoneTileCapacity(l.facesHeight)).toBe(4);
  });

  it('a tall screen takes no more than its share of the window', () => {
    const l = phoneScreensLayout(390, 844, 9 / 16, 56, 132)!;
    expect(l.screen.h).toBe(Math.round(844 * PHONE_SCREEN_MAX_SHARE));
    expect(l.facesHeight).toBeGreaterThan(0);
  });

  it('360×640: the faces still have a row', () => {
    const l = phoneScreensLayout(360, 640, W16_9, 56, 132)!;
    expect(l.screen.h).toBe(203);
    expect(phoneTileCapacity(l.facesHeight)).toBeGreaterThanOrEqual(2);
    expect(l.facesHeight).toBeGreaterThan(100);
  });

  it('unmeasured: nothing', () => {
    expect(phoneScreensLayout(0, 0, W16_9, 56, 132)).toBeNull();
  });

  it('a swipe steps through the screens and stops at the ends', () => {
    const ids = ['a', 'b', 'c'];
    expect(stepScreen(ids, 'a', 1)).toBe('b');
    expect(stepScreen(ids, 'c', 1)).toBe('c');
    expect(stepScreen(ids, 'b', -1)).toBe('a');
    expect(stepScreen(ids, 'a', -1)).toBe('a');
    expect(stepScreen(ids, null, 1)).toBe('b');
    expect(stepScreen([], null, 1)).toBeNull();
  });
});
