import { describe, expect, it } from 'vitest';
import { mergeBoxes } from './mergeProbe';

describe('mergeBoxes', () => {
  it('gives every stream a 16:9 box inside the picture, none overlapping', () => {
    expect(mergeBoxes(1, 1920, 1080)).toEqual([{ x: 0, y: 0, w: 1920, h: 1080 }]);
    expect(mergeBoxes(2, 1920, 1080)).toEqual([
      { x: 0, y: 270, w: 960, h: 540 },
      { x: 960, y: 270, w: 960, h: 540 },
    ]);
    expect(mergeBoxes(4, 1920, 1080).map((b) => [b.x, b.y])).toEqual([[0, 0], [960, 0], [0, 540], [960, 540]]);
  });
});
