import { describe, expect, it } from 'vitest';
import { gridShape } from './gridShape';

describe('gridShape', () => {
  it('keeps the square-ish grid on a landscape stage', () => {
    expect(gridShape(1, 1280, 720)).toEqual({ cols: 1, rows: 1 });
    expect(gridShape(2, 1280, 720)).toEqual({ cols: 2, rows: 1 });
    expect(gridShape(3, 1280, 720)).toEqual({ cols: 2, rows: 2 });
    expect(gridShape(5, 1280, 720)).toEqual({ cols: 3, rows: 2 });
  });

  it('keeps it on an unmeasured stage', () => {
    expect(gridShape(2, 0, 0)).toEqual({ cols: 2, rows: 1 });
  });

  it('stacks 16:9 streams in one column on an upright phone', () => {
    expect(gridShape(2, 390, 844)).toEqual({ cols: 1, rows: 2 });
    expect(gridShape(3, 390, 844)).toEqual({ cols: 1, rows: 3 });
    expect(gridShape(4, 390, 844)).toEqual({ cols: 1, rows: 4 });
  });

  it('goes to two columns when one would shrink the pictures more', () => {
    // 8 rows of 100 px: 178 px wide pictures; 2 × 4 rows: 200 px wide.
    expect(gridShape(8, 400, 800)).toEqual({ cols: 2, rows: 4 });
  });
});
