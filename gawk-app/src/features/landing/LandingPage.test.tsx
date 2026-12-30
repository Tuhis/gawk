// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { LandingPage } from './LandingPage';
import { CODE_HINT_BAD_LINK, CODE_HINT_UNUSABLE, LANDING_TAGLINE } from './landingCopy';
import { noteLeft } from '../../lib/leftNote';
import { SITE_DOWNLOAD_URL, SITE_URL, SOURCE_URL } from '../../config';
import { DEFAULT_SERVER_ID, useTransportStore } from '../../state/transportStore';
import { useBlockStore } from '../report/blockStore';

afterEach(cleanup);

// A typed code goes through #/join/, which asks the relay whether it names a
// room or a broadcast. The landing page itself never decides, and offers no
// "start a room" (rooms are made from a broadcast; the one thing started
// here without one is a call, below).
describe('LandingPage join box (R42)', () => {
  it('routes a completed code through #/join/ and offers no start-a-room action', () => {
    window.location.hash = '';
    render(<LandingPage />);
    fireEvent.change(screen.getByLabelText('Join code'), { target: { value: 'ab2cd3' } });
    expect(window.location.hash).toBe('#/join/AB2CD3');
    expect(screen.queryByText(/start a room/i)).toBeNull();
  });
});

// R91 (docs/95 OD1, D4): the heading, and "Start a call" where the
// deployment says its relay allows calls.
describe('LandingPage calls (R91)', () => {
  afterEach(() => {
    delete window.__GAWK_CONFIG__;
    window.location.hash = '';
  });

  it('heads the code boxes "Join with a code"', () => {
    render(<LandingPage />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Join with a code');
    expect(screen.queryByText('Join a stream')).toBeNull();
  });

  it('offers no "Start a call" unless config.js says startCalls', () => {
    render(<LandingPage />);
    expect(screen.queryByRole('button', { name: /Start a call/ })).toBeNull();
    cleanup();
    window.__GAWK_CONFIG__ = { startCalls: false };
    render(<LandingPage />);
    expect(screen.queryByRole('button', { name: /Start a call/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Start a stream/ })).toBeTruthy();
  });

  it('with startCalls, "Start a stream" and "Start a call" are buttons, and the call goes to #/call', () => {
    window.__GAWK_CONFIG__ = { startCalls: true };
    render(<LandingPage />);
    const call = screen.getByRole('button', { name: /Start a call/ });
    const stream = screen.getByRole('button', { name: /Start a stream/ });
    expect(call.textContent?.trim()).toBe('Start a call');
    expect(call.parentElement).toBe(stream.parentElement);
    expect(stream.compareDocumentPosition(call) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(call);
    expect(window.location.hash).toBe('#/call');
    // Still nothing that starts a room.
    expect(screen.queryByText(/start a room/i)).toBeNull();
  });
});

// UX review 2026-12-29: what someone without a code meets.
describe('LandingPage for a first visit', () => {
  const type = (value: string) => fireEvent.change(screen.getByLabelText('Join code'), { target: { value } });

  beforeEach(() => {
    window.location.hash = '';
  });

  it('keeps the bright button on what can be pressed: Start a stream, then Join', () => {
    render(<LandingPage />);
    const cls = (name: string) => screen.getByRole('button', { name }).className;
    const [join, stream] = [cls('Join'), cls('Start a stream')];
    expect(join).not.toBe(stream);
    type('K7QMXR');
    expect(cls('Join')).toMatch(/primary/);
    expect(cls('Start a stream')).toMatch(/secondary/);
    expect(stream).toMatch(/primary/);
  });

  it('says what gawk is', () => {
    render(<LandingPage />);
    expect(screen.getByText(LANDING_TAGLINE)).toBeTruthy();
  });

  it.each([
    ['https://gawk.ioio.fi/#/view/K7QMXR', '#/view/K7QMXR'],
    ['https://gawk.ioio.fi/#/room/K7QMXR', '#/room/K7QMXR'],
    ['gawk.ioio.fi/#/join/K7QMXR', '#/join/K7QMXR'],
    ['Watch K7QMXR on gawk https://gawk.ioio.fi/#/view/K7QMXR', '#/view/K7QMXR'],
    [
      'https://gawk.ioio.fi/#/view/K7QMXR?relay=https%3A%2F%2Frelay.example%3A4433',
      '#/view/K7QMXR?relay=https%3A%2F%2Frelay.example%3A4433',
    ],
  ])('opens a pasted link %s', (link, hash) => {
    render(<LandingPage />);
    type(link);
    expect(window.location.hash).toBe(hash);
  });

  it.each(['https://example.com/watch', 'https://gawk.ioio.fi/#/debug/view'])(
    'says %s is not a stream, room or call link, and stays',
    (link) => {
      render(<LandingPage />);
      type(link);
      expect(window.location.hash).toBe('');
      expect(screen.getByTestId('code-hint').textContent).toBe(CODE_HINT_BAD_LINK);
      type('A');
      expect(screen.getByTestId('code-hint').textContent).toBe('');
    },
  );

  it('explains a character no code has, until the next good one', () => {
    render(<LandingPage />);
    type('0');
    expect(screen.getByTestId('code-hint').textContent).toBe(CODE_HINT_UNUSABLE);
    type('A');
    expect(screen.getByTestId('code-hint').textContent).toBe('');
  });

  // The server chip and the footer were two boxes pinned at fixed heights: a
  // footer that wrapped (the operator's contact, on a phone) slid under it.
  it('lays the server chip and the footer out in one flow, so a wrapped footer moves it', () => {
    const css = readFileSync(resolve(__dirname, 'landing.module.css'), 'utf8');
    for (const cls of ['foot', 'chipRow']) {
      const rule = new RegExp(`\\.${cls} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
      expect(rule).not.toMatch(/position:\s*(absolute|fixed)/);
    }
  });
});

// The front-door footer. The links are quiet by design, so the thing worth
// pinning down is that they exist and point somewhere real, and that the ones
// leaving the app carry rel="noopener noreferrer".
describe('LandingPage footer', () => {
  it('links to the terms route', () => {
    render(<LandingPage />);
    const terms = screen.getByRole('link', { name: 'Terms of use' });
    expect(terms.getAttribute('href')).toBe('#/terms');
  });

  it('links to the source repository in a new tab', () => {
    render(<LandingPage />);
    const source = screen.getByRole('link', { name: 'GitHub' });
    expect(source.getAttribute('href')).toBe(SOURCE_URL);
    expect(SOURCE_URL).toMatch(/^https:\/\/github\.com\//);
    expect(source.getAttribute('target')).toBe('_blank');
    expect(source.getAttribute('rel')).toBe('noopener noreferrer');
  });

  // The project site and, separately, its Download section: the native apps
  // are the one thing a user of this UI may need that the UI itself cannot
  // give them.
  it('links to the project site and straight to the app downloads, in new tabs', () => {
    render(<LandingPage />);
    const about = screen.getByRole('link', { name: 'About' });
    expect(about.getAttribute('href')).toBe(SITE_URL);
    expect(SITE_URL).toMatch(/^https:\/\/[^/]+\/gawk\/$/);
    const download = screen.getByRole('link', { name: 'Get the app' });
    expect(download.getAttribute('href')).toBe(SITE_DOWNLOAD_URL);
    expect(SITE_DOWNLOAD_URL).toBe(`${SITE_URL}#download`);
    for (const a of [about, download]) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });

  it('orders the footer: about, download, terms, source', () => {
    render(<LandingPage />);
    const names = screen
      .getAllByRole('link')
      .filter((a) => a.closest('footer'))
      .map((a) => a.textContent?.trim());
    expect(names).toEqual(['About', 'Get the app', 'Terms of use', 'GitHub']);
  });
});

// R74 (docs/76 §6.1 item 5): a standalone PoP's join link lands here with
// `?relay=<lan-ip>&certHash=…`. The page offers to keep that server, and its
// own hops stay on it until then.
describe('LandingPage on a link-named server (R74)', () => {
  const H1 = '11'.repeat(32);
  const H2 = '22'.repeat(32);
  const POP = 'https://192.168.1.20:4433';
  const suffix = `?relay=${encodeURIComponent(POP)}&certHash=${H1},${H2}`;

  beforeEach(() => {
    localStorage.clear();
    const s = useTransportStore.getState();
    s.reloadFromStorage();
    s.selectServer(DEFAULT_SERVER_ID);
    s.setSessionOverride(null);
    s.setRelayLinkNote(null);
  });

  it('offers nothing extra on the user’s own server', () => {
    render(<LandingPage />);
    expect(screen.queryByRole('button', { name: 'Save and use this server' })).toBeNull();
  });

  it('“Save and use this server” saves the relay with its pins and selects it', () => {
    useTransportStore.getState().setSessionOverride(POP, [H1, H2]);
    render(<LandingPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Save and use this server' }));

    const s = useTransportStore.getState();
    const saved = s.servers.find((e) => e.url === POP);
    expect(saved).toBeDefined();
    expect(saved?.certHashes).toEqual([H1, H2]);
    expect(s.selectedServerId).toBe(saved?.id);
    // Still resolving the same relay, now as a saved entry, so the offer goes.
    expect(s.serverUrl).toBe(POP);
    expect(s.certHashes).toEqual([H1, H2]);
    expect(screen.queryByRole('button', { name: 'Save and use this server' })).toBeNull();

    // Selected for good: a later plain visit stays on it.
    s.setSessionOverride(null);
    expect(useTransportStore.getState().serverUrl).toBe(POP);
    expect(useTransportStore.getState().certHashes).toEqual([H1, H2]);
  });

  it('keeps the link’s server on the join and start-a-stream hops', () => {
    useTransportStore.getState().setSessionOverride(POP, [H1, H2]);
    render(<LandingPage />);
    fireEvent.change(screen.getByLabelText('Join code'), { target: { value: 'ab2cd3' } });
    expect(window.location.hash).toBe(`#/join/AB2CD3${suffix}`);
    fireEvent.click(screen.getByRole('button', { name: /Start a stream/ }));
    expect(window.location.hash).toBe(`#/broadcast${suffix}`);
  });

  it('keeps the link’s server on the start-a-call hop (R91)', () => {
    window.__GAWK_CONFIG__ = { startCalls: true };
    useTransportStore.getState().setSessionOverride(POP, [H1, H2]);
    render(<LandingPage />);
    fireEvent.click(screen.getByRole('button', { name: /Start a call/ }));
    expect(window.location.hash).toBe(`#/call${suffix}`);
    delete window.__GAWK_CONFIG__;
  });

  it('shows the link note', () => {
    useTransportStore.getState().setRelayLinkNote('a quiet note');
    render(<LandingPage />);
    expect(screen.getByRole('status').textContent).toBe('a quiet note');
  });
});

// Mobile review F8: leaving from a stage's Leave lands here with a way back.
describe('LandingPage after a Leave', () => {
  afterEach(() => sessionStorage.clear());

  it('offers to rejoin the room just left, once', () => {
    noteLeft({ kind: 'room', code: 'MKYKK9', href: '#/room/MKYKK9' });
    render(<LandingPage />);
    expect(screen.getByText(/Left room MKYKK9/)).toBeTruthy();
    const rejoin = screen.getByRole('link', { name: 'Rejoin' });
    expect(rejoin.getAttribute('href')).toBe('#/room/MKYKK9');
    cleanup();
    render(<LandingPage />);
    expect(screen.queryByRole('link', { name: 'Rejoin' })).toBeNull();
  });

  it('never links off the site from a stored note', () => {
    sessionStorage.setItem('gawk:left', JSON.stringify({ kind: 'room', code: 'X', href: 'https://evil.example/' }));
    render(<LandingPage />);
    expect(screen.queryByRole('link', { name: 'Rejoin' })).toBeNull();
  });
});

// R100 (docs/103 OD25, D22, §5.6): the deployment's contact in the footer,
// nowhere when unset, and the Blocked page once something is blocked.
describe('LandingPage footer (R100)', () => {
  afterEach(() => {
    delete window.__GAWK_CONFIG__;
    localStorage.clear();
    useBlockStore.getState().reload();
  });

  it('shows no contact when operatorContact is unset', () => {
    render(<LandingPage />);
    expect(screen.queryByTestId('landing-contact')).toBeNull();
  });

  it('shows the operator contact as a mailto link', () => {
    window.__GAWK_CONFIG__ = { operatorContact: 'info@tuhismedia.fi' };
    render(<LandingPage />);
    expect(screen.getByTestId('landing-contact').textContent).toBe('Contact: info@tuhismedia.fi');
    expect(screen.getByRole('link', { name: 'info@tuhismedia.fi' }).getAttribute('href')).toBe('mailto:info@tuhismedia.fi');
  });

  it('links #/blocked only once something is blocked', () => {
    render(<LandingPage />);
    expect(screen.queryByRole('link', { name: 'Blocked' })).toBeNull();
    cleanup();
    useBlockStore.getState().block({ server: 'https://a.test', kind: 'stream', broadcastIds: ['AB2CD3'], nickname: '' });
    render(<LandingPage />);
    expect(screen.getByRole('link', { name: 'Blocked' }).getAttribute('href')).toBe('#/blocked');
  });
});

