import { describe, expect, it } from 'vitest';
import type { PixelRect } from './area';
import { findInside, measureLeak, NO_LEAK, percentile, placements, stampAge, stampBits, verdictOf, type CropResult, type Pixels } from './areaCropCheck';

const RED = [210, 0, 0];
const GREEN = [0, 170, 0];
const BLUE = [0, 0, 190];
const GREY = [128, 128, 128];

function picture(width: number, height: number, at: (x: number, y: number) => number[]): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([...at(x, y), 255], (y * width + x) * 4);
  return { data, width, height };
}
const within = (r: PixelRect, x: number, y: number) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
const bars = (x: number) => (Math.floor(x / 16) % 2 ? GREEN : BLUE);

describe('findInside', () => {
  const page = { x: 40, y: 60, width: 400, height: 240 };
  const screen = (inside: PixelRect) =>
    picture(500, 360, (x, y) => (within(inside, x, y) ? bars(x) : within(page, x, y) ? RED : GREY));

  it('finds the bars inside the red, wherever the page is on the screen', () => {
    const inside = { x: 80, y: 100, width: 320, height: 160 };
    expect(findInside(screen(inside))).toEqual(inside);
  });

  it('stays inside when the picture is not on even pixels', () => {
    expect(findInside(screen({ x: 81, y: 101, width: 321, height: 161 }))).toEqual({ x: 82, y: 102, width: 320, height: 160 });
  });

  it('finds nothing on another screen, or when the picture is covered', () => {
    expect(findInside(picture(500, 360, () => GREY))).toBeNull();
    expect(findInside(picture(500, 360, (x) => bars(x)))).toBeNull();
    expect(findInside(picture(500, 360, () => RED))).toBeNull();
  });
});

describe('measureLeak', () => {
  it('is clean on the bars alone', () => {
    const leak = measureLeak(picture(64, 64, (x) => bars(x)));
    expect(leak.red).toBe(0);
    expect(leak.edge).toBeLessThan(0.01);
  });

  it.each([
    ['left', (x: number) => x === 0],
    ['right', (x: number) => x === 63],
    ['top', (_: number, y: number) => y === 0],
    ['bottom', (_: number, y: number) => y === 63],
  ])('sees one line of red at the %s', (_, red) => {
    const leak = measureLeak(picture(64, 64, (x, y) => (red(x, y) ? RED : bars(x))));
    expect(leak.red).toBeCloseTo(1 / 64);
    expect(leak.edge).toBeGreaterThan(0.95);
  });

  it('sees a blended edge', () => {
    const leak = measureLeak(picture(64, 64, (x) => (x === 0 ? [52, 127, 0] : GREEN)));
    expect(leak.red).toBe(0);
    expect(leak.edge).toBeCloseTo(0.25, 1);
  });
});

it('places every area inside, of one size per group, touching each corner', () => {
  const inside = { x: 154, y: 88, width: 2250, height: 1264 };
  for (const group of placements(inside)) {
    for (const { area } of group) {
      expect([area.x, area.y, area.width, area.height].every((n) => n % 2 === 0)).toBe(true);
      expect(within(inside, area.x, area.y)).toBe(true);
      expect(within(inside, area.x + area.width - 1, area.y + area.height - 1)).toBe(true);
      expect([area.width, area.height]).toEqual([group[0].area.width, group[0].area.height]);
    }
  }
  const last = placements(inside)[1][3].area;
  expect([last.x + last.width, last.y + last.height]).toEqual([2404, 1352]);
});

describe('verdictOf', () => {
  const seen = { red: 0.2, edge: 1 };
  const result = (way: string, over: Partial<CropResult> = {}): CropResult => ({
    way, encoders: 'avc1 hardware', pictures: 40, cut: 40, sent: 40, wrongSize: 0, leak: NO_LEAK, worstAt: '', padding: null, ...over,
  });
  const verdict = (direct: Partial<CropResult>, copy: Partial<CropResult> = {}, whole = seen) =>
    verdictOf(whole, result('copy', copy), result('direct', direct)).verdict;

  it('passes only a clean cut', () => {
    expect(verdict({})).toBe('safe');
    expect(verdict({ leak: { red: 0.0001, edge: 0 } })).toBe('unsafe');
    expect(verdict({ leak: { red: 0, edge: 0.2 } })).toBe('unsafe');
    expect(verdict({ wrongSize: 1 })).toBe('unsafe');
    expect(verdict({ padding: 0.5 })).toBe('unsafe');
  });

  it('says when the frames were not cut without a copy after all', () => {
    expect(verdict({ cut: 32 })).toBe('unsupported');
  });

  it('never passes a check that could not have failed', () => {
    expect(verdict({}, {}, NO_LEAK)).toBe('inconclusive');
    expect(verdict({ pictures: 39 })).toBe('inconclusive');
    expect(verdict({ pictures: 0, sent: 40 })).toBe('inconclusive');
    expect(verdict({ encoders: 'avc1 software' })).toBe('inconclusive');
    expect(verdict({}, { leak: seen })).toBe('inconclusive');
  });
});

it('percentile', () => {
  expect(percentile([], 0.5)).toBeNull();
  expect(percentile([3, 1, 2], 0.5)).toBe(2);
  expect(percentile([1, 2, 3, 4], 0.95)).toBe(4);
});

it('reads back how old a stamped picture is, across the wrap', () => {
  expect(stampAge(stampBits(1234.9), 1300)).toBe(66);
  expect(stampAge(stampBits(16380), 16390)).toBe(10);
});
