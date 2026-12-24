// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { TermsPage } from './TermsPage';
import { HomeIcon } from '../../ui/Icons';

function mockFetch(impl: (url: string) => Promise<Response> | Response) {
  const fn = vi.fn((url: string) => Promise.resolve(impl(url)));
  vi.stubGlobal('fetch', fn as unknown as typeof fetch);
  return fn;
}

beforeEach(() => {
  delete (window as { __GAWK_CONFIG__?: unknown }).__GAWK_CONFIG__;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as { __GAWK_CONFIG__?: unknown }).__GAWK_CONFIG__;
});

describe('TermsPage', () => {
  // P2: the power glyph means "leave"; Home gets a house.
  it('marks Home with the house icon, not the exit glyph', () => {
    mockFetch(() => new Response('', { status: 200 }));
    render(<TermsPage />);
    const home = screen.getByRole('button', { name: /home/i }).querySelector('svg')!.outerHTML;
    const { container } = render(<HomeIcon />);
    expect(home).toBe(container.querySelector('svg')!.outerHTML);
  });

  it('renders the bundled default and issues no fetch when termsUrl is unset', () => {
    const fetchFn = mockFetch(() => new Response('', { status: 200 }));
    render(<TermsPage />);
    expect(screen.getByRole('heading', { name: /terms of use/i })).toBeTruthy();
    expect(screen.getByText(/governed by the laws of Finland/i)).toBeTruthy();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  // Always-on collection has to be stated, not merely permitted by the broad
  // rights Section 6 already reserves. The text must name both what IS
  // collected and what is NOT: silence about the second half is what makes a
  // privacy claim unverifiable.
  it('states the telemetry practice, including what is not collected', () => {
    render(<TermsPage />);
    expect(screen.getByText(/technical performance measurements/i)).toBeTruthy();
    expect(screen.getByText(/coarse browser and operating-system category/i)).toBeTruthy();
    const notCollected = screen.getByText(/does not include any broadcast audio or video/i);
    expect(notCollected.textContent).toMatch(/your IP address/i);
    expect(notCollected.textContent).toMatch(/full browser user-agent string/i);
    expect(notCollected.textContent).toMatch(/follows you between sessions/i);
    // And it must not undermine Section 7's existing no-media-recording claim.
    expect(screen.getByText(/does not persistently record or store broadcast media/i)).toBeTruthy();
  });

  // R93 (docs/97 D14): calls report only while the box is ticked, it starts
  // ticked, and the terms say both in the telemetry paragraph itself.
  it('says calls report only while Send anonymous diagnostics is ticked, and how to untick it', () => {
    render(<TermsPage />);
    const p = screen.getByText(/technical performance measurements/i).closest('p')!;
    expect(p.textContent).toMatch(/In calls \(rooms where people can turn on\s+their cameras\)/);
    expect(p.textContent).toMatch(/including voice and camera playback statistics/);
    expect(p.textContent).toMatch(/only while “Send anonymous diagnostics” is ticked\s+when\s+you join or start the call/);
    expect(p.textContent).toMatch(/It is ticked unless you untick it/);
    expect(p.textContent).toMatch(/if you untick it, none are\s+collected from your browser while you are in the call/);
  });

  // R89 (docs/93 §6): the terms cover room cameras before cameras are on
  // anywhere, and say plainly that cameras are screened.
  it('covers room cameras and says they are screened', () => {
    render(<TermsPage />);
    expect(screen.getByText(/show\s+their camera to one another/i)).toBeTruthy();
    expect(screen.getByText(/everyone who is in the room can then see it/i)).toBeTruthy();
    expect(screen.getByText(/Cameras are screened in the same way as screens/i)).toBeTruthy();
    expect(screen.getByText(/every other person who can be seen or heard has agreed to it/i)).toBeTruthy();
    expect(screen.getByText(/camera picture of a person is personal data/i)).toBeTruthy();
    // The recording paragraph still holds, cameras included.
    expect(screen.getByText(/That\s+includes camera pictures: a camera is relayed to the people in its room/i)).toBeTruthy();
  });

  it('renders a fetched override in place of the default', async () => {
    window.__GAWK_CONFIG__ = { termsUrl: '/terms.html' };
    mockFetch(() => new Response('<h1>Custom terms</h1><p>house rules</p>', { status: 200 }));
    render(<TermsPage />);
    await waitFor(() => expect(screen.getByText('house rules')).toBeTruthy());
    // The bundled text is gone once the override lands.
    expect(screen.queryByText(/governed by the laws of Finland/i)).toBeNull();
  });

  it('sanitizes the override end-to-end (no script executes)', async () => {
    window.__GAWK_CONFIG__ = { termsUrl: '/terms.html' };
    (window as { __pwned?: number }).__pwned = 0;
    mockFetch(
      () =>
        new Response(
          '<h1>Custom</h1><p>ok</p><script>window.__pwned=1</script><img src=x onerror="window.__pwned=1">',
          { status: 200 },
        ),
    );
    render(<TermsPage />);
    await waitFor(() => expect(screen.getByText('ok')).toBeTruthy());
    expect((window as { __pwned?: number }).__pwned).toBe(0);
    expect(document.querySelector('script')).toBeNull();
  });

  it('falls back to the bundled default on a 404', async () => {
    window.__GAWK_CONFIG__ = { termsUrl: '/terms.html' };
    mockFetch(() => new Response('not found', { status: 404 }));
    render(<TermsPage />);
    // The default is shown immediately and stays (fetch resolves 404).
    await waitFor(() => expect(screen.getByText(/governed by the laws of Finland/i)).toBeTruthy());
  });

  it('falls back to the bundled default when the fetch rejects', async () => {
    window.__GAWK_CONFIG__ = { termsUrl: '/terms.html' };
    mockFetch(() => Promise.reject(new Error('offline')));
    render(<TermsPage />);
    await waitFor(() => expect(screen.getByText(/governed by the laws of Finland/i)).toBeTruthy());
  });

  // R100 (docs/103 §5.7, §5.8, OD20, OD25).
  it('carries the zero-tolerance clause and the Report and Block paragraph', () => {
    mockFetch(() => new Response('', { status: 404 }));
    render(<TermsPage />);
    expect(screen.getByText('There is no tolerance for objectionable content or abusive users.')).toBeTruthy();
    expect(screen.getByText('Report and block.')).toBeTruthy();
  });

  it('shows the deployment contact under the terms, and nothing when unset', () => {
    mockFetch(() => new Response('', { status: 404 }));
    render(<TermsPage />);
    expect(screen.queryByTestId('operator-contact')).toBeNull();
    cleanup();
    window.__GAWK_CONFIG__ = { operatorContact: 'info@tuhismedia.fi' };
    render(<TermsPage />);
    expect(screen.getByTestId('operator-contact').textContent).toBe('Contact: info@tuhismedia.fi');
  });
});
