// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BroadcastView } from '../api/types.ts';
import { useLiveStore } from '../state/liveStore.ts';
import { useUiStore } from '../state/uiStore.ts';

// The find box: a join code resolves server-side to the obfuscated key the
// page is labelled with. The box only exists where the backend offers that.

const probeResolve = vi.fn<() => Promise<boolean>>();
const resolveCode = vi.fn<(code: string) => Promise<string | null>>();
vi.mock('../api/client.ts', () => ({
  probeResolve: () => probeResolve(),
  resolveCode: (c: string) => resolveCode(c),
}));

const { FindStream } = await import('./FindStream.tsx');

const b = (broadcastKey: string): BroadcastView => ({
  broadcastKey,
  lifecycle: 'live',
  severity: 'ok',
  worstViewer: 'ok',
  viewers: 1,
  uptimeMs: 1,
});

beforeEach(() => {
  probeResolve.mockResolvedValue(true);
  useLiveStore.setState({ snapshot: { atMs: 1, live: [b('aaaaaaaaaaaa')], ended: [b('bbbbbbbbbbbb')] } });
  useUiStore.setState({ foundKey: null });
});

afterEach(() => {
  cleanup();
  probeResolve.mockReset();
  resolveCode.mockReset();
  useLiveStore.setState({ snapshot: null });
  useUiStore.setState({ foundKey: null });
});

const box = () => screen.findByRole('textbox', { name: 'Find a stream by its broadcast code' });

async function find(code: string) {
  fireEvent.change(await box(), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: 'Find' }));
}

describe('FindStream', () => {
  it('renders nothing on a backend without the lookup', async () => {
    probeResolve.mockResolvedValue(false);
    const { container } = render(<FindStream />);
    await waitFor(() => expect(probeResolve).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  it('highlights a code that resolves to a broadcast on the page, silently', async () => {
    resolveCode.mockResolvedValue('bbbbbbbbbbbb');
    render(<FindStream />);
    await find(' AB12CD ');
    await waitFor(() => expect(useUiStore.getState().foundKey).toBe('bbbbbbbbbbbb'));
    expect(resolveCode).toHaveBeenCalledWith('AB12CD');
    expect(screen.queryByText('not on this page')).toBeNull();
  });

  it('says a resolved broadcast is not on this page rather than calling it an error', async () => {
    resolveCode.mockResolvedValue('cccccccccccc');
    render(<FindStream />);
    await find('AB12CD');
    expect(await screen.findByText('not on this page')).toBeTruthy();
    expect(useUiStore.getState().foundKey).toBe('cccccccccccc');
  });

  it('clears the highlight, the code and the message', async () => {
    resolveCode.mockResolvedValue('cccccccccccc');
    render(<FindStream />);
    await find('AB12CD');
    await screen.findByText('not on this page');
    fireEvent.click(screen.getByRole('button', { name: 'clear' }));
    expect(useUiStore.getState().foundKey).toBeNull();
    expect(((await box()) as HTMLInputElement).value).toBe('');
    expect(screen.queryByText('not on this page')).toBeNull();
    expect(screen.queryByRole('button', { name: 'clear' })).toBeNull();
  });

  it('an empty submit clears a previous find without asking the server', async () => {
    useUiStore.setState({ foundKey: 'aaaaaaaaaaaa' });
    render(<FindStream />);
    await find('   ');
    await waitFor(() => expect(useUiStore.getState().foundKey).toBeNull());
    expect(resolveCode).not.toHaveBeenCalled();
  });

  it('shows the lookup’s error', async () => {
    resolveCode.mockRejectedValue(new Error('HTTP 500'));
    render(<FindStream />);
    await find('AB12CD');
    expect(await screen.findByText('HTTP 500')).toBeTruthy();
  });

  it('removes itself when the lookup turns out not to be offered', async () => {
    resolveCode.mockResolvedValue(null);
    render(<FindStream />);
    await find('AB12CD');
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  });
});
