import { describe, expect, it } from 'vitest';
import { MAX_ZOOM, NO_ZOOM, clampPan, zoomFor, zoomTransform } from './stageGestures';

describe('stage pinch geometry', () => {
  it('scales with the distance between the fingers', () => {
    expect(zoomFor(NO_ZOOM, 100, 200, 0, 0, 400, 300).scale).toBe(2);
  });

  it('never zooms out past the whole picture, and stops at 4×', () => {
    expect(zoomFor(NO_ZOOM, 200, 100, 0, 0, 400, 300)).toEqual(NO_ZOOM);
    expect(zoomFor(NO_ZOOM, 10, 1000, 0, 0, 400, 300).scale).toBe(MAX_ZOOM);
  });

  it('snaps back to no zoom just above 1×', () => {
    expect(zoomFor({ scale: 2, x: 50, y: 0 }, 100, 51, 0, 0, 400, 300)).toEqual(NO_ZOOM);
  });

  it('keeps a pan inside the scaled picture', () => {
    // At 2× a 400×300 stage may move 200 px sideways and 150 px up or down.
    expect(clampPan({ scale: 2, x: 999, y: -999 }, 400, 300)).toEqual({ scale: 2, x: 200, y: -150 });
    expect(clampPan({ scale: 1, x: 30, y: 30 }, 400, 300)).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it('writes no transform at 1×', () => {
    expect(zoomTransform(NO_ZOOM)).toBeUndefined();
    expect(zoomTransform({ scale: 2, x: 10, y: -5 })).toBe('translate(10px, -5px) scale(2)');
  });
});
