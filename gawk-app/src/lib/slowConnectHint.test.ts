// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SLOW_CONNECT_MS, privateRelayHint, useSlowConnectHint } from './slowConnectHint';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3.1 Mobile/15E148 Safari/604.1';
const MAC_SAFARI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Safari/605.1.15';
const IOS_CHROME =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/158.0.0.0 Mobile/15E148 Safari/604.1';
const MAC_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

describe('privateRelayHint', () => {
  it('names the setting where each Safari has it', () => {
    expect(privateRelayHint(IPHONE, 5)).toContain('in Settings →');
    expect(privateRelayHint(MAC_SAFARI, 0)).toContain('in System Settings →');
    // An iPad says it is a Mac; its touch points give it away.
    expect(privateRelayHint(MAC_SAFARI, 5)).toContain('in Settings →');
  });

  it('says nothing outside Safari, which Private Relay does not cover', () => {
    expect(privateRelayHint(IOS_CHROME, 5)).toBeNull();
    expect(privateRelayHint(MAC_CHROME, 0)).toBeNull();
    expect(privateRelayHint('', 0)).toBeNull();
  });
});

describe('useSlowConnectHint', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const start = (waiting: boolean, failed = false) =>
    renderHook((p: { waiting: boolean; failed: boolean }) => useSlowConnectHint(p.waiting, p.failed), {
      initialProps: { waiting, failed },
    });
  const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));

  it('waits before it speaks, and keeps the hint on the failure that follows', () => {
    const h = start(true);
    pass(SLOW_CONNECT_MS - 1);
    expect(h.result.current).toBeNull();
    pass(1);
    expect(h.result.current).toContain('Private Relay');
    h.rerender({ waiting: false, failed: true });
    expect(h.result.current).toContain('Private Relay');
    // Try again starts a new wait.
    h.rerender({ waiting: true, failed: false });
    expect(h.result.current).toBeNull();
  });

  it('says nothing about a dial that failed fast: something answered it', () => {
    const h = start(true);
    pass(1000);
    h.rerender({ waiting: false, failed: true });
    pass(SLOW_CONNECT_MS * 2);
    expect(h.result.current).toBeNull();
  });

  it('forgets a slow start once connected, so a later failure is not blamed on it', () => {
    const h = start(true);
    pass(SLOW_CONNECT_MS);
    h.rerender({ waiting: false, failed: false });
    expect(h.result.current).toBeNull();
    h.rerender({ waiting: false, failed: true });
    expect(h.result.current).toBeNull();
  });
});
