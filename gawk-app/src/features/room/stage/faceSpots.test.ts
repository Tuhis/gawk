// Where a dragged face sits (R89 CM10, docs/93 §5.5, D28, D29).
import { describe, expect, it } from 'vitest';
import {
  COLUMN_SIDE_PX,
  FACE_GAP_PX,
  NAME_CHIP_PX,
  SNAP_PX,
  STRIP_SIDE_PX,
  STRIP_TOP_PX,
  columnSlots,
  focusGeometry,
  nearestFree,
  rectAt,
  resolveSpots,
  snapSpot,
  type Rect,
} from './faceSpots';

const AREA: Rect = { x: 100, y: 50, w: 600, h: 400 };
const FACE = { w: 100, h: 100 };

const overlap = (a: Rect, b: Rect, gap: number) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

describe('spots', () => {
  it('a spot is a fraction of the travel: 0 flush with the start, 1 with the end', () => {
    expect(rectAt({ x: 0, y: 0 }, FACE, AREA)).toEqual({ x: 100, y: 50, w: 100, h: 100 });
    expect(rectAt({ x: 1, y: 1 }, FACE, AREA)).toEqual({ x: 600, y: 350, w: 100, h: 100 });
    expect(rectAt({ x: 0.5, y: 0.5 }, FACE, AREA)).toEqual({ x: 350, y: 200, w: 100, h: 100 });
    // Out of range or not a number: inside the area all the same.
    expect(rectAt({ x: 4, y: Number.NaN }, FACE, AREA)).toEqual({ x: 600, y: 50, w: 100, h: 100 });
  });

  it('a spot survives a resize: an edge stays an edge, the middle the middle', () => {
    const bigger: Rect = { x: 0, y: 0, w: 1000, h: 800 };
    expect(rectAt({ x: 1, y: 0 }, FACE, bigger)).toMatchObject({ x: 900, y: 0 });
    expect(rectAt({ x: 0.5, y: 0.5 }, FACE, bigger)).toMatchObject({ x: 450, y: 350 });
  });

  it('let go freely, a face stays where it was let go', () => {
    expect(snapSpot(350, 200, FACE, AREA)).toEqual({ x: 0.5, y: 0.5 });
  });

  it(`let go within ${SNAP_PX} px of an edge it snaps onto it, at two edges into the corner`, () => {
    expect(snapSpot(100 + SNAP_PX - 1, 200, FACE, AREA)).toEqual({ x: 0, y: 0.5 });
    expect(snapSpot(100 + SNAP_PX, 200, FACE, AREA).x).toBeCloseTo(SNAP_PX / 500);
    expect(snapSpot(600 - SNAP_PX + 1, 350 - 5, FACE, AREA)).toEqual({ x: 1, y: 1 });
  });

  it('let go past an edge, it lands on that edge: it never leaves its area', () => {
    expect(snapSpot(-500, 2000, FACE, AREA)).toEqual({ x: 0, y: 1 });
    expect(snapSpot(5000, -40, FACE, AREA)).toEqual({ x: 1, y: 0 });
  });

  it('an area no bigger than the face has one place', () => {
    expect(snapSpot(30, 30, FACE, { x: 0, y: 0, w: 100, h: 80 })).toEqual({ x: 0, y: 0 });
  });
});

describe('no pile-up', () => {
  it('a free place is taken as it is', () => {
    const want = rectAt({ x: 0.5, y: 0.5 }, FACE, AREA);
    expect(nearestFree(want, AREA, [])).toEqual(want);
  });

  it('a taken place gives the nearest free one, with the gap kept, inside the area', () => {
    const taken = { x: 350, y: 200, w: 100, h: 100 };
    const got = nearestFree(taken, AREA, [taken])!;
    expect(overlap(got, taken, FACE_GAP_PX)).toBe(false);
    expect(Math.hypot(got.x - taken.x, got.y - taken.y)).toBeLessThanOrEqual(FACE.w + FACE_GAP_PX + 8);
    expect(got.x).toBeGreaterThanOrEqual(AREA.x);
    expect(got.x + got.w).toBeLessThanOrEqual(AREA.x + AREA.w);
  });

  it('no room left: null', () => {
    expect(nearestFree({ x: 0, y: 0, w: 100, h: 100 }, { x: 0, y: 0, w: 120, h: 120 }, [{ x: 0, y: 0, w: 120, h: 120 }])).toBeNull();
  });

  it('every face asking for the same place: none overlaps another or an obstacle, the first keeps it', () => {
    const obstacle = { x: 100, y: 50, w: 150, h: 400 };
    const faces = ['a', 'b', 'c', 'd', 'e', 'f'].map((key) => ({ key, spot: { x: 0.5, y: 0.5 } }));
    const got = resolveSpots(faces, FACE, AREA, [obstacle]);
    const boxes = [...got.values()];
    expect(boxes.every((b) => b !== null)).toBe(true);
    expect(got.get('a')).toEqual(rectAt({ x: 0.5, y: 0.5 }, FACE, AREA));
    for (let i = 0; i < boxes.length; i++) {
      expect(overlap(boxes[i]!, obstacle, FACE_GAP_PX)).toBe(false);
      for (let j = i + 1; j < boxes.length; j++) expect(overlap(boxes[i]!, boxes[j]!, FACE_GAP_PX)).toBe(false);
    }
  });

  it('more faces than the area holds: the rest get null (they go back to the column)', () => {
    const small: Rect = { x: 0, y: 0, w: 210, h: 100 };
    const faces = ['a', 'b', 'c'].map((key) => ({ key, spot: { x: 0, y: 0 } }));
    const got = resolveSpots(faces, FACE, small, []);
    expect([...got.values()].filter((b) => b !== null)).toHaveLength(2);
    expect(got.get('c')).toBeNull();
  });
});

describe('Focus geometry', () => {
  const base = {
    width: 1200,
    height: 800,
    bubble: 84,
    speaker: 136,
    side: 'left' as const,
    columnPlaces: 3,
    thumbs: 2,
    thumbWidth: 216,
    thumbHeight: 122,
    topBand: 72,
    bottomBand: 96,
    columnGap: 22,
  };

  it('the area is the stage less the sides and the header and footer bands', () => {
    expect(focusGeometry(base).area).toEqual({ x: COLUMN_SIDE_PX, y: 72, w: 1200 - 2 * COLUMN_SIDE_PX, h: 800 - 72 - 96 });
  });

  it('a placed face takes the speaker’s size whoever it is, and its name chip', () => {
    expect(focusGeometry(base).box).toEqual({ w: 136, h: 136 + NAME_CHIP_PX });
  });

  it('the column is on its side, centred, with room for the speaker; the thumbnails opposite', () => {
    const g = focusGeometry(base);
    const h = 3 * 84 + 2 * 22 + (136 - 84) + NAME_CHIP_PX;
    expect(g.column).toEqual({ x: COLUMN_SIDE_PX, y: (800 - h) / 2, w: 136, h });
    expect(g.thumbs).toEqual({ x: 1200 - STRIP_SIDE_PX - 216, y: STRIP_TOP_PX, w: 216, h: 2 * 122 + 8 });
    const right = focusGeometry({ ...base, side: 'right' });
    expect(right.column!.x).toBe(1200 - COLUMN_SIDE_PX - 136);
    expect(right.thumbs!.x).toBe(STRIP_SIDE_PX);
  });

  it('an empty column and no thumbnails are no obstacle', () => {
    const g = focusGeometry({ ...base, columnPlaces: 0, thumbs: 0 });
    expect(g.column).toBeNull();
    expect(g.thumbs).toBeNull();
  });

  it('the column’s places are centred on the stage, the speaker’s taller, all as wide as the speaker’s', () => {
    expect(columnSlots([84, 136, 84], 24, 136, 800, 22)).toEqual([
      { x: 24, y: (800 - 348) / 2, w: 136, h: 84 },
      { x: 24, y: (800 - 348) / 2 + 106, w: 136, h: 136 },
      { x: 24, y: (800 - 348) / 2 + 264, w: 136, h: 84 },
    ]);
  });
});
