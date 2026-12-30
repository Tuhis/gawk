// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AuthSession, SessionState } from '@gawk/oidc-session';

import { useAuthStore } from './auth.ts';
import { AuthGate } from './AuthGate.tsx';

// The gate's states auth.test.tsx does not reach through a real session: a
// failed sign-in, a signed-out page, and the probe's own retry.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useAuthStore.setState({ mode: 'pending', session: null, probeError: null, idpUnavailable: null });
});

function stubSession(state: SessionState) {
  const beginLogin = vi.fn(async () => undefined);
  const session = {
    subscribe: () => () => undefined,
    getState: () => state,
    beginLogin,
    logout: vi.fn(async () => undefined),
  } as unknown as AuthSession;
  return { session, beginLogin };
}

const gate = () =>
  render(
    <AuthGate>
      <p>dashboard</p>
    </AuthGate>,
  );

describe('AuthGate', () => {
  it('says a failed sign-in, with the IdP’s message, and offers to try again', () => {
    const { session, beginLogin } = stubSession({ status: 'error', message: 'invalid_grant' });
    useAuthStore.setState({ mode: 'oidc', session });
    gate();
    expect(screen.getByRole('heading', { name: 'Sign-in failed' })).toBeTruthy();
    expect(screen.getByText('invalid_grant')).toBeTruthy();
    expect(screen.queryByText('dashboard')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(beginLogin).toHaveBeenCalledTimes(1);
  });

  it('falls back to a generic message when the error has none', () => {
    const { session } = stubSession({ status: 'error' });
    useAuthStore.setState({ mode: 'oidc', session });
    gate();
    expect(screen.getByText('sign-in failed')).toBeTruthy();
  });

  it('after signing out, offers to sign in again', () => {
    const { session, beginLogin } = stubSession({ status: 'idle' });
    useAuthStore.setState({ mode: 'oidc', session });
    gate();
    expect(screen.getByRole('heading', { name: 'Signed out' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(beginLogin).toHaveBeenCalledTimes(1);
  });

  it('says it is signing in while the flow runs', () => {
    const { session } = stubSession({ status: 'authenticating' });
    useAuthStore.setState({ mode: 'oidc', session });
    gate();
    expect(screen.getByText('Signing in…')).toBeTruthy();
  });

  it('renders nothing behind it while the mode is still unknown', () => {
    gate();
    expect(screen.getByText('Loading…')).toBeTruthy();
    cleanup();
    useAuthStore.setState({ mode: 'oidc', session: null });
    gate();
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(screen.queryByText('dashboard')).toBeNull();
  });

  it('re-probes the mode from the failure page, and lets the page through once it answers', async () => {
    useAuthStore.setState({ mode: 'failed', probeError: 'GET auth/config: HTTP 502' });
    const fetchMock = vi.fn(async () => new Response('', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    gate();
    expect(screen.getByText('GET auth/config: HTTP 502')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('dashboard')).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('auth/config', { cache: 'no-store' }));
  });
});
