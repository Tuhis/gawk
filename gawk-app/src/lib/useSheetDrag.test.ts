import { describe, expect, it } from 'vitest';
import { CLOSE_PX, EXPAND_PX, sheetMove } from './useSheetDrag';

describe('sheet drag', () => {
  it('a tap on the grabber toggles the two heights', () => {
    expect(sheetMove(0, false)).toBe('toggle');
    expect(sheetMove(3, true)).toBe('toggle');
  });

  it('a pull down closes the medium sheet and lowers the tall one', () => {
    expect(sheetMove(CLOSE_PX, false)).toBe('close');
    expect(sheetMove(CLOSE_PX + 40, true)).toBe('collapse');
  });

  it('a pull up raises it', () => {
    expect(sheetMove(-EXPAND_PX, false)).toBe('expand');
    expect(sheetMove(-EXPAND_PX * 2, true)).toBe('stay');
  });

  it('a short drag springs back', () => {
    expect(sheetMove(CLOSE_PX - 1, false)).toBe('stay');
    expect(sheetMove(-EXPAND_PX + 1, false)).toBe('stay');
  });
});
