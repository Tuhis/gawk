// R91 CL13 (docs/95 D8, §5.5): several screens on a phone held upright.

import { describe, expect, it } from 'vitest';
import { PHONE_SCREEN_MAX_SHARE, phoneScreensLayout, stepScreen } from './phoneScreens';
import { phoneTileCapacity } from './stagePeople';

const W16_9 = 16 / 9;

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
