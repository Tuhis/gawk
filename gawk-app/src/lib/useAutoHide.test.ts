// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useAutoHide } from './useAutoHide';
import { DOUBLE_TAP_MS } from './gestureTargets';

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

  // Mobile review F12 (review round 1, findings 1 and 2): on a touch screen
  // a confirmed single tap on the picture toggles the controls, as in
  // YouTube's player. It is decided on release, after the double-tap window:
  // a pinch, a drag, a double tap or a tap on a control never toggles them.
  type P = { id?: number; x?: number; y?: number; primary?: boolean; type?: string };
  const fire = (target: EventTarget, kind: string, { id = 1, x = 100, y = 100, primary = true, type = 'touch' }: P = {}) => {
    const e = new Event(kind, { bubbles: true });
    Object.defineProperties(e, {
      pointerType: { value: type },
      pointerId: { value: id },
      clientX: { value: x },
      clientY: { value: y },
      isPrimary: { value: primary },
    });
    act(() => void target.dispatchEvent(e));
  };
  const tap = (target: EventTarget = document.body, p: P = {}) => {
    fire(target, 'pointerdown', p);
    fire(target, 'pointerup', p);
  };
  const settle = () => act(() => vi.advanceTimersByTime(DOUBLE_TAP_MS + 1));

  it('a single tap on the stage hides visible controls, and the next shows them', () => {
    const { result } = renderHook(() => useAutoHide(3000, true, { tapToHide: true }));
    tap();
    settle();
    expect(result.current).toBe(false);
    tap();
    settle();
    expect(result.current).toBe(true);
  });

  it('a tap on a control, or on anything with a button role, never hides them', () => {
    const { result } = renderHook(() => useAutoHide(3000, true, { tapToHide: true }));
    for (const el of [document.createElement('button'), Object.assign(document.createElement('div'), { role: 'button' })]) {
      if (el.tagName === 'DIV') el.setAttribute('role', 'button');
      document.body.appendChild(el);
      tap(el);
      settle();
      expect(result.current).toBe(true);
      el.remove();
    }
  });

  it('a pinch, a drag and a double tap leave them as they were', () => {
    const { result } = renderHook(() => useAutoHide(3000, true, { tapToHide: true }));
    // Pinch: a second finger joins before the first lifts.
    fire(document.body, 'pointerdown', { id: 1 });
    fire(document.body, 'pointerdown', { id: 2, x: 200, primary: false });
    fire(document.body, 'pointerup', { id: 2, x: 260, primary: false });
    fire(document.body, 'pointerup', { id: 1, x: 40 });
    settle();
    expect(result.current).toBe(true);
    // Drag.
    fire(document.body, 'pointerdown', { id: 3 });
    fire(document.body, 'pointerup', { id: 3, x: 180 });
    settle();
    expect(result.current).toBe(true);
    // Double tap.
    tap(document.body, { id: 4 });
    tap(document.body, { id: 5 });
    settle();
    expect(result.current).toBe(true);
  });

  // Review round 2 on #924 (finding 1): a near miss on a control, then a
  // quick second tap that hits it, must not hide the controls after the
  // control has acted.
  it('a tap on a control cancels a stage tap still waiting to toggle', () => {
    const { result } = renderHook(() => useAutoHide(3000, true, { tapToHide: true }));
    const button = document.createElement('button');
    document.body.appendChild(button);
    tap(document.body, { id: 1 });
    tap(button, { id: 2 });
    settle();
    expect(result.current).toBe(true);
    button.remove();
  });

  it('a mouse click never hides them', () => {
    const { result } = renderHook(() => useAutoHide(3000, true, { tapToHide: true }));
    tap(document.body, { type: 'mouse' });
    settle();
    expect(result.current).toBe(true);
  });
});
