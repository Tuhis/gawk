// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useFlash } from './useFlash';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('useFlash', () => {
  it('is off until flashed, then on for the period', () => {
    const { result } = renderHook(() => useFlash(1800));
    expect(result.current[0]).toBe(false);
    act(() => result.current[1]());
    expect(result.current[0]).toBe(true);
    act(() => vi.advanceTimersByTime(1799));
    expect(result.current[0]).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current[0]).toBe(false);
  });

  // A second copy restarts the flash: the first one's timer must not cut
  // the second short.
  it('a flash during a flash restarts the period', () => {
    const { result } = renderHook(() => useFlash(1800));
    act(() => result.current[1]());
    act(() => vi.advanceTimersByTime(1000));
    act(() => result.current[1]());
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current[0]).toBe(true);
    act(() => vi.advanceTimersByTime(800));
    expect(result.current[0]).toBe(false);
  });

  it('leaves no timer behind when unmounted mid-flash', () => {
    const { result, unmount } = renderHook(() => useFlash(1800));
    act(() => result.current[1]());
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hands back the same flash function on every render', () => {
    const { result, rerender } = renderHook(() => useFlash(1800));
    const first = result.current[1];
    rerender();
    expect(result.current[1]).toBe(first);
  });
});
