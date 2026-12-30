// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { href, parseHash, popHref, reportHref, timelineHref, useRoute } from './router.ts';

describe('portal routes (§4.9)', () => {
  it('lands on broadcasts for an empty hash', () => {
    expect(parseHash('').view).toBe('broadcasts');
    expect(parseHash('#/').view).toBe('broadcasts');
  });

  it('resolves the route every webhook payload points at', () => {
    // `portalUrl` in a webhook is `<external-url>/#/broadcasts?key=<key>`
    // (§4.10). It is followed from a phone, cold, before the operator is even
    // signed in — so this exact shape has to resolve, key included.
    const payloadUrl = 'https://admin.example.com/#/broadcasts?key=3f9a1c2b4d5e';
    const route = parseHash(payloadUrl.slice(payloadUrl.indexOf('#')));
    expect(route.view).toBe('broadcasts');
    expect(route.key).toBe('3f9a1c2b4d5e');
  });

  it('reads an empty key from a hash carrying none', () => {
    expect(parseHash('#/broadcasts').key).toBe('');
    expect(parseHash('#/bans?state=all').key).toBe('');
  });

  it('resolves every view', () => {
    for (const view of [
      'broadcasts',
      'reports',
      'bans',
      'events',
      'relays',
      'webhooks',
      'rooms',
      'pops',
      'calibration',
      'api',
    ] as const) {
      expect(parseHash(href(view)).view).toBe(view);
    }
  });

  it('resolves one PoP by name as the pops detail (R74)', () => {
    const route = parseHash(popHref('assembly-2026'));
    expect(route.view).toBe('pops');
    expect(route.detail).toBe('assembly-2026');
    expect(parseHash('#/pops').detail).toBe('');
  });

  it('resolves the incident a report page points at (R100)', () => {
    // `portalUrl` on a report.* event is `<external-url>/#/reports/<id>`.
    const payloadUrl = 'https://admin.example.com/#/reports/17';
    const route = parseHash(payloadUrl.slice(payloadUrl.indexOf('#')));
    expect(route.view).toBe('reports');
    expect(route.detail).toBe('17');
    expect(reportHref(17)).toBe('#/reports/17');
  });

  it('resolves the route a room webhook points at, key included (R42)', () => {
    // `portalUrl` on a room.* event is `<external-url>/#/rooms?key=<roomKey>`
    // — the HMAC'd key, never the code (docs/44 D16).
    const route = parseHash('#/rooms?key=9c1d2e3f4a5b');
    expect(route.view).toBe('rooms');
    expect(route.key).toBe('9c1d2e3f4a5b');
  });

  it('resolves #/api, which is a bookmark a bot author keeps (R48)', () => {
    expect(parseHash('#/api').view).toBe('api');
    expect(href('api')).toBe('#/api');
  });

  // Redoc 3 runs inside the API view's own HashRouter with base `/api`
  // (docs/49 D5, revised 2026-11-01), so every page of the reference is a
  // route under #/api — including the field anchors it appends after a second
  // `#`. A reload, a bookmark, a pasted link or the Back button must land on
  // the API page, not on not-found.
  it('resolves the routes Redoc 3 writes on the API page', () => {
    for (const hash of [
      '#/api/bans/createban',
      '#/api/section/ban-mutations',
      '#/api/bans/listbans#bans/listbans/t=request&in=query&path=state',
    ]) {
      expect(parseHash(hash).view, hash).toBe('api');
    }
  });

  // Redoc 2 wrote these into the address bar (its scroll spy rewrote the
  // fragment as the reader scrolled), so operators bookmarked them. They must
  // still reach the API page, which rewrites them to the Redoc 3 route.
  it('resolves the fragments Redoc 2 wrote, so old bookmarks still land (R48)', () => {
    for (const hash of [
      '#tag/identity/operation/getMe',
      '#tag/bans/operation/listBans',
      '#operation/killBroadcast',
      '#section/Authentication',
      '#tag/rooms',
    ]) {
      expect(parseHash(hash).view, hash).toBe('api');
    }
  });

  it('still names a genuinely unknown route, Redoc or not', () => {
    // The allowance is three known fragment roots, not "anything unknown is
    // the API page" — that would swallow every typo and dead deep link.
    expect(parseHash('#tagged/thing').view).toBe('not-found');
    expect(parseHash('#operations/killBroadcast').view).toBe('not-found');
    expect(parseHash('#sections/auth').view).toBe('not-found');
  });

  it('names an unknown route instead of silently landing somewhere', () => {
    const route = parseHash('#/nonsense');
    expect(route.view).toBe('not-found');
    expect(route.path).toBe('/nonsense');
  });

  it("resolves one broadcast's moderation timeline by its key (R70)", () => {
    const route = parseHash(timelineHref('3f9a1c2b4d5e'));
    expect(route.view).toBe('broadcasts');
    expect(route.detail).toBe('3f9a1c2b4d5e');
    expect(parseHash('#/broadcasts').detail).toBe('');
    expect(parseHash('#/broadcasts?key=3f9a1c2b4d5e').detail).toBe('');
  });

  it('ignores a query inside the hash', () => {
    expect(parseHash('#/bans?state=all').view).toBe('bans');
  });
});

describe('the live route (§4.9)', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  // The OIDC callback lands on `origin + pathname` with NO fragment — a
  // redirect URI cannot carry one — and `session.ts` puts the deep link back
  // with `history.replaceState` (§4.8). `replaceState` fires no `hashchange`,
  // so a route snapshotted once at module load stays the empty callback hash
  // and every deep link silently renders broadcasts.
  it('reads a hash installed by replaceState, which fires no hashchange', () => {
    window.history.replaceState(null, '', '#/relays');
    const { result } = renderHook(() => useRoute());
    expect(result.current.view).toBe('relays');
  });

  it('follows a hashchange', () => {
    window.history.replaceState(null, '', '#/broadcasts');
    const { result } = renderHook(() => useRoute());
    expect(result.current.view).toBe('broadcasts');
    act(() => {
      window.history.replaceState(null, '', '#/webhooks');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(result.current.view).toBe('webhooks');
  });
});
