// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useThemeStore } from '../state/theme.ts';
import { axisStyle, hatchPattern } from './echarts.ts';
import { readPalette, severityColor, severityTint, usePalette } from './palette.ts';

// The chart layer's colours come from the stylesheet's tokens (docs/86 TU3),
// and a severity's hue is never invented for `unknown`.

afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.style.removeProperty('--bad');
  useThemeStore.setState({ pref: 'dark', theme: 'dark' });
});

describe('palette', () => {
  it('reads the theme’s tokens, falling back to the dark set where none is defined', () => {
    document.documentElement.style.setProperty('--bad', '#ff0000');
    const p = readPalette('light');
    expect(p.theme).toBe('light');
    expect(p.bad).toBe('#ff0000');
    expect(p.ok).toBe('#46c25a');
    expect(p.series).toHaveLength(5);
  });

  it('maps a severity to its tint and solid colour; unknown has no hue', () => {
    const p = readPalette('dark');
    expect(['bad', 'warn', 'ok', 'unknown'].map((s) => severityTint(p, s))).toEqual([p.badBg, p.warnBg, p.okBg, p.hatch]);
    expect(['bad', 'warn', 'ok', 'unknown'].map((s) => severityColor(p, s))).toEqual([p.bad, p.warn, p.ok, p.text3]);
  });

  it('gives a new palette only when the theme changes', () => {
    const { result, rerender } = renderHook(() => usePalette());
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
    act(() => useThemeStore.setState({ theme: 'light' }));
    expect(result.current).not.toBe(first);
    expect(result.current.theme).toBe('light');
  });

  it('styles every axis from the palette', () => {
    const p = readPalette('dark');
    expect(axisStyle(p)).toEqual({
      axisLine: { lineStyle: { color: p.lineStrong } },
      axisTick: { show: false },
      axisLabel: { color: p.text3, fontSize: 10, fontFamily: p.sans },
      splitLine: { lineStyle: { color: p.line } },
    });
  });
});

describe('hatchPattern', () => {
  it('falls back to the flat colour where there is no 2-D canvas', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    expect(hatchPattern('rgba(1, 2, 3, 0.2)')).toBe('rgba(1, 2, 3, 0.2)');
  });

  it('draws a diagonal 7×7 hatch in the colour once, and reuses it', () => {
    const stroke = vi.fn();
    const g = { strokeStyle: '', lineWidth: 0, beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke };
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(g as unknown as CanvasRenderingContext2D);
    const a = hatchPattern('#abcdef');
    const b = hatchPattern('#abcdef');
    if (typeof a === 'string' || typeof b === 'string') throw new Error('expected a pattern');
    expect(a.repeat).toBe('repeat');
    expect([a.image.width, a.image.height]).toEqual([7, 7]);
    expect(g.strokeStyle).toBe('#abcdef');
    expect(b.image).toBe(a.image);
    expect(getContext).toHaveBeenCalledTimes(1);
    expect(stroke).toHaveBeenCalledTimes(1);
  });

  it('falls back to the flat colour if the canvas throws', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      throw new Error('no canvas');
    });
    expect(hatchPattern('#010101')).toBe('#010101');
  });
});
