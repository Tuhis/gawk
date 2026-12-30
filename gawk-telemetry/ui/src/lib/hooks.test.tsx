// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Meta } from '../api/types.ts';
import { useMetaStore } from '../state/metaStore.ts';
import { useAnnotations } from './useAnnotations.ts';
import { NARROW, useNarrow } from './useNarrow.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  useMetaStore.setState({ meta: null });
});

describe('useNarrow', () => {
  it('follows the phone breakpoint as it changes', () => {
    let cb: (() => void) | undefined;
    const mq = {
      matches: false,
      addEventListener: (_: string, f: () => void) => (cb = f),
      removeEventListener: vi.fn(),
    };
    const queried: string[] = [];
    vi.stubGlobal('matchMedia', (q: string) => (queried.push(q), mq));
    const { result, unmount } = renderHook(() => useNarrow());
    expect(result.current).toBe(false);
    expect(queried[0]).toBe(NARROW);
    mq.matches = true;
    act(() => cb!());
    expect(result.current).toBe(true);
    unmount();
    expect(mq.removeEventListener).toHaveBeenCalledWith('change', cb);
  });

  it('assumes the desktop console without matchMedia', () => {
    vi.stubGlobal('matchMedia', () => {
      throw new Error('none');
    });
    expect(renderHook(() => useNarrow()).result.current).toBe(false);
  });
});

describe('useAnnotations', () => {
  const enable = () => useMetaStore.setState({ meta: { annotations: true } as Meta });

  it('asks for nothing when notes are disabled', () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    const { result } = renderHook(() => useAnnotations({ sessionId: 's1' }));
    expect(result.current.enabled).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });

  it('loads a session’s notes when enabled', async () => {
    enable();
    const note = { id: 'n1', sessionId: 's1', text: 'hi', author: 'a', createdAtMs: 1 };
    const f = vi.fn(async () => new Response(JSON.stringify([note]), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', f);
    const { result } = renderHook(() => useAnnotations({ sessionId: 's1' }));
    await waitFor(() => expect(result.current.notes).toEqual([note]));
    expect(String((f.mock.calls[0] as unknown[])[0])).toContain('session=s1');
  });

  it('shows no notes, rather than failing the page, when the read fails', async () => {
    enable();
    let fail = false;
    const note = { id: 'n1', text: 'hi', author: 'a', createdAtMs: 1 };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        fail ? new Response('', { status: 500 }) : new Response(JSON.stringify([note]), { headers: { 'content-type': 'application/json' } }),
      ),
    );
    const { result } = renderHook(() => useAnnotations({ broadcastKey: 'k' }));
    await waitFor(() => expect(result.current.notes).toHaveLength(1));
    fail = true;
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.notes).toEqual([]));
  });
});
