import { describe, expect, it } from 'vitest';
import { shrunkArea, shrunkCaptureWidth,
  areaFromPixels,
  areaPixels,
  drawArea,
  moveArea,
  resizeArea,
  sameShape,
  targetPixels,
  wideArea,
  type AreaRect,
} from './area';

const ULTRAWIDE = { width: 5120, height: 1440 };
const HD = { width: 1920, height: 1080 };

describe('areaPixels (docs/105 D2)', () => {
  const sources = [ULTRAWIDE, HD, { width: 3440, height: 1440 }, { width: 1367, height: 769 }, { width: 2561, height: 1081 }];

  it('is even and inside the source for every rounding case', () => {
    for (const source of sources) {
      for (let i = 0; i <= 40; i++) {
        for (const size of [0.0713, 0.25, 0.333333, 0.5, 0.66667, 0.98765, 1]) {
          const at = (i / 40) * (1 - size);
          const px = areaPixels({ left: at, top: at, width: size, height: size }, source)!;
          for (const n of [px.x, px.y, px.width, px.height]) expect(n % 2).toBe(0);
          expect(px.x).toBeGreaterThanOrEqual(0);
          expect(px.y).toBeGreaterThanOrEqual(0);
          expect(px.x + px.width).toBeLessThanOrEqual(source.width);
          expect(px.y + px.height).toBeLessThanOrEqual(source.height);
        }
      }
    }
  });

  it('has one pixel size at every position', () => {
    for (const source of sources) {
      const sizes = new Set<string>();
      for (let i = 0; i <= 500; i++) {
        const px = areaPixels({ left: (i / 500) * 0.6, top: (i / 500) * 0.55, width: 0.4, height: 0.45 }, source)!;
        sizes.add(`${px.width}x${px.height}`);
      }
      expect([...sizes]).toHaveLength(1);
    }
  });

  it('survives a trip through fractions', () => {
    const px = { x: 1280, y: 0, width: 2560, height: 1440 };
    expect(areaPixels(areaFromPixels(px, ULTRAWIDE), ULTRAWIDE)).toEqual(px);
  });

  it('is null for a rectangle that is not one', () => {
    const bad = (r: Partial<AreaRect>) => areaPixels({ left: 0, top: 0, width: 0.5, height: 0.5, ...r }, HD);
    expect(bad({ width: 0 })).toBeNull();
    expect(bad({ height: -1 })).toBeNull();
    expect(bad({ left: NaN })).toBeNull();
  });
});

describe('targetPixels (docs/105 D4)', () => {
  const rect = { left: 0.25, top: 0, width: 0.5, height: 1 };

  it('keeps the area at another resolution of the same shape', () => {
    expect(targetPixels({ rect, source: ULTRAWIDE }, { width: 2560, height: 720 })).toEqual({ x: 640, y: 0, width: 1280, height: 720 });
  });

  it('refuses a source of another shape instead of guessing', () => {
    expect(targetPixels({ rect, source: ULTRAWIDE }, HD)).toBeNull();
  });

  it('takes everything only when the whole screen was chosen', () => {
    expect(targetPixels('whole', HD)).toEqual({ x: 0, y: 0, ...HD });
  });

  it('treats under 1 % as rounding', () => {
    expect(sameShape({ width: 1920, height: 1080 }, { width: 1366, height: 768 })).toBe(true);
    expect(sameShape({ width: 1920, height: 1080 }, { width: 1920, height: 1200 })).toBe(false);
    expect(sameShape({ width: 0, height: 0 }, HD)).toBe(false);
  });
});

describe('editing', () => {
  const px = { x: 400, y: 200, width: 640, height: 360 };

  it('moves inside the source and keeps the size', () => {
    expect(moveArea(px, -9999, 9999, HD)).toEqual({ x: 0, y: 720, width: 640, height: 360 });
  });

  it('snaps a moved edge or the centre to a guide, and not without reach', () => {
    expect(moveArea(px, -395, 0, HD, 10).x).toBe(0);
    expect(moveArea(px, 236, 0, HD, 10).x).toBe(640); // both edges on thirds
    expect(moveArea(px, -395, 0, HD).x).toBe(5);
  });

  it('resizes from the held edge only, never under the smallest', () => {
    expect(resizeArea(px, { h: 1, v: 0 }, 100, 50, HD)).toEqual({ ...px, width: 740 });
    expect(resizeArea(px, { h: -1, v: -1 }, 5000, 5000, HD)).toEqual({ x: 720, y: 380, width: 320, height: 180 });
    expect(resizeArea(px, { h: 1, v: 1 }, 5000, 5000, HD)).toEqual({ x: 400, y: 200, width: 1520, height: 880 });
  });

  it('snaps to 16:9 near it', () => {
    const r = resizeArea(px, { h: 1, v: 1 }, 160, 85, HD, 8);
    expect(r.width / r.height).toBeCloseTo(16 / 9, 6);
    const free = resizeArea(px, { h: 1, v: 1 }, 160, 85, HD);
    expect(free.width / free.height).not.toBeCloseTo(16 / 9, 3);
  });

  it('draws from a point in any direction, inside the source', () => {
    expect(drawArea({ x: 100, y: 100 }, { x: 900, y: 700 }, HD)).toEqual({ x: 100, y: 100, width: 800, height: 600 });
    expect(drawArea({ x: 900, y: 700 }, { x: 100, y: 100 }, HD)).toEqual({ x: 100, y: 100, width: 800, height: 600 });
    expect(drawArea({ x: 1919, y: 1079 }, { x: 1920, y: 1080 }, HD)).toEqual({ x: 1600, y: 900, width: 320, height: 180 });
    expect(drawArea({ x: -50, y: -50 }, { x: 5000, y: 5000 }, HD)).toEqual({ x: 0, y: 0, ...HD });
  });

  it('works on a source smaller than the smallest area', () => {
    const tiny = { width: 200, height: 100 };
    expect(drawArea({ x: 10, y: 10 }, { x: 50, y: 50 }, tiny)).toEqual({ x: 0, y: 0, ...tiny });
  });

  it('offers a centred 16:9 area that is a part of the screen', () => {
    expect(wideArea(ULTRAWIDE)).toEqual({ x: 1280, y: 0, width: 2560, height: 1440 });
    const hd = wideArea(HD);
    expect(hd.width).toBe(1280);
    expect(hd.height).toBe(720);
  });
});

describe('an area the browser shrinks', () => {
  const source = { width: 5120, height: 1440 };
  const shrink = (area: { x: number; y: number; width: number; height: number }) => {
    const width = shrunkCaptureWidth(area, source, 1920)!;
    const shrunk = { width, height: Math.round((width * source.height) / source.width) };
    return { shrunk, out: shrunkArea(area, source, shrunk)! };
  };

  it('leaves an area that fits alone', () => {
    expect(shrunkCaptureWidth({ width: 1920, height: 1080 }, source, 1920)).toBeNull();
  });

  it.each([2000, 2252, 2560, 3000, 4999])('fills the limit from %i pixels, and one size wherever it is', (width) => {
    const sizes = new Set<string>();
    for (let x = 0; x + width <= source.width; x += 37) {
      const area = { x, y: 100, width, height: 1100 };
      const { shrunk, out } = shrink(area);
      sizes.add(`${out.width}x${out.height}`);
      expect(out.width).toBe(1920);
      expect([out.x, out.y, out.width, out.height].every((n) => n % 2 === 0)).toBe(true);
      // At least a pixel in from where the edges land.
      const [kx, ky] = [shrunk.width / source.width, shrunk.height / source.height];
      expect(out.x).toBeGreaterThanOrEqual(area.x * kx + 1);
      expect(out.x + out.width).toBeLessThanOrEqual((area.x + area.width) * kx - 1 + 1e-6);
      expect(out.y).toBeGreaterThanOrEqual(area.y * ky + 1);
      expect(out.y + out.height).toBeLessThanOrEqual((area.y + area.height) * ky - 1 + 1e-6);
    }
    expect(sizes.size).toBe(1);
  });

  it('goes by the longer side', () => {
    const tall = { width: 1400, height: 2400 };
    expect(shrunkCaptureWidth(tall, { width: 1440, height: 2560 }, 1920)).toBe(Math.ceil((1440 * 1924) / 2400));
  });
});
