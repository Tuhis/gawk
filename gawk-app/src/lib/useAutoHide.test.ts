// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useAutoHide } from './useAutoHide';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('useAutoHide', () => {
  it('is visible on mount and hides after the idle window', () => {
    const { result } = renderHook(() => useAutoHide(3000, true));
    expect(result.current).toBe(true);
    act(() => vi.advanceTimersByTime(3000));
    expect(result.current).toBe(false);
  });

  it('reveals again on pointer activity, then re-hides', () => {
    const { result } = renderHook(() => useAutoHide(3000, true));
    act(() => vi.advanceTimersByTime(3000));
    expect(result.current).toBe(false);

    act(() => window.dispatchEvent(new Event('pointermove')));
    expect(result.current).toBe(true);

    act(() => vi.advanceTimersByTime(3000));
    expect(result.current).toBe(false);
  });

  it('stays visible while disabled', () => {
    const { result } = renderHook(() => useAutoHide(3000, false));
    expect(result.current).toBe(true);
    act(() => vi.advanceTimersByTime(10_000));
    expect(result.current).toBe(true);
  });

  // Mobile review F12: on a touch screen a tap on the picture shows the
  // controls, and a second tap hides them, as in YouTube's player. A tap on a
  // control never hides them.
  it('a tap on the stage hides visible controls when tapToHide is on', () => {
    const { result } = renderHook(() => useAutoHide(3000, true, { tapToHide: true }));
    expect(result.current).toBe(true);
    const tap = (target: EventTarget) => {
      const e = new Event('pointerdown', { bubbles: true });
      Object.defineProperty(e, 'pointerType', { value: 'touch' });
      act(() => void target.dispatchEvent(e));
    };
    tap(document.body);
    expect(result.current).toBe(false);
    tap(document.body);
    expect(result.current).toBe(true);
    const button = document.createElement('button');
    document.body.appendChild(button);
    tap(button);
    expect(result.current).toBe(true);
    button.remove();
  });

  it('a mouse click never hides them', () => {
    const { result } = renderHook(() => useAutoHide(3000, true, { tapToHide: true }));
    const e = new Event('pointerdown', { bubbles: true });
    Object.defineProperty(e, 'pointerType', { value: 'mouse' });
    act(() => void document.body.dispatchEvent(e));
    expect(result.current).toBe(true);
  });
});
