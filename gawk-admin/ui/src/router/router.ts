// Hash routing for the portal (docs/42 §4.9), telemetry's tiny-router pattern.
//
// Hash routes, not the History API, and that is load-bearing rather than a
// habit: the embed server's SPA fallback assumes it, the server never sees a
// fragment, and the same deep link works on `/`, on a port-forward and under an
// Ingress sub-path. It also keeps the OIDC redirect URI stable — the redirect
// URI registered at the IdP is `origin + pathname`, and every route the
// operator can be on lives after the `#`, so no route needs its own
// registration.
//
// `#/broadcasts` is the default AND the route webhook payloads point at
// (`portalUrl`, §4.10), so it must resolve from a cold, unauthenticated load.

import { useSyncExternalStore } from 'react';

export type ViewName =
  | 'broadcasts'
  | 'reports'
  | 'bans'
  | 'events'
  | 'relays'
  | 'webhooks'
  | 'rooms'
  | 'pops'
  | 'calibration'
  | 'api'
  | 'not-found';

export interface Route {
  view: ViewName;
  /** The raw hash path, for naming an unknown route rather than swallowing it. */
  path: string;
  /**
   * `?key=<broadcastKey>` — the pre-filled filter a webhook payload's
   * `portalUrl` carries (§4.10), so a paged operator lands on the offending
   * row rather than matching a 12-hex key against a fleet by eye. The HMAC'd
   * key, never a raw ID (D8). Empty when the hash carries none. Room events
   * (R42) use the same shape on `#/rooms?key=<roomKey>`.
   */
  key: string;
  /**
   * The path's second segment: `#/broadcasts/<broadcastKey>` is one
   * broadcast's moderation timeline (R70, docs/72 D9), `#/pops/<name>`
   * one PoP's detail page (R74), and `#/reports/<id>` one report incident
   * (R100). Empty otherwise.
   */
  detail: string;
}

// `rooms` resolves whether or not the deployment serves it: a webhook's deep
// link must land on the view, and the view itself is what says "not enabled"
// when the API answers 404 — a not-found page would read as a broken link.
// `calibration` (R40) follows the same rule.
const VIEWS: readonly ViewName[] = [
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
];

/**
 * Fragment roots Redoc 2 wrote on the API page (R48).
 *
 * Redoc 2 owned `location.hash` while it was mounted: its scroll spy and
 * sidebar wrote `#tag/<tag>/operation/<id>`, `#operation/<id>` and
 * `#section/<Name>`, so operators bookmarked and shared those. Redoc 3
 * (2026-11-01) runs inside the API view's own router and keeps every docs
 * route under `#/api/...`, which resolves through `VIEWS` like any other
 * route — but the old links are still out there, so these roots still land
 * on the API page, and `ApiView` rewrites one to the route it means
 * (`apiDocs.ts`, `legacyDocsRoute`).
 */
const REDOC_FRAGMENTS: readonly string[] = ['tag', 'operation', 'section'];

export function parseHash(hash: string): Route {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const [pathPart = '', queryPart = ''] = raw.split('?');
  const key = new URLSearchParams(queryPart).get('key') ?? '';
  const segments = pathPart.split('/').filter(Boolean);
  if (segments.length === 0) return { view: 'broadcasts', path: pathPart, key, detail: '' };
  const head = segments[0] as ViewName;
  if (VIEWS.includes(head)) return { view: head, path: pathPart, key, detail: segments[1] ?? '' };
  if (REDOC_FRAGMENTS.includes(segments[0])) return { view: 'api', path: pathPart, key, detail: '' };
  // Named, not silently redirected: a link that lands nowhere should say so
  // rather than look like it worked.
  return { view: 'not-found', path: pathPart, key, detail: '' };
}

export function href(view: ViewName): string {
  return `#/${view}`;
}

/** One broadcast's moderation timeline, by its HMAC'd key — never a raw ID. */
export function timelineHref(broadcastKey: string): string {
  return `#/broadcasts/${encodeURIComponent(broadcastKey)}`;
}

/** One report incident (R100, docs/103 §5.5): where a report page links. */
export function reportHref(id: number): string {
  return `#/reports/${id}`;
}

/** The Rooms view filtered to one room, by its HMAC'd key or its code. */
export function roomHref(key: string): string {
  return `#/rooms?key=${encodeURIComponent(key)}`;
}

/** One PoP's detail page (R74, docs/76 §7.2), by its CR name. */
export function popHref(name: string): string {
  return `#/pops/${encodeURIComponent(name)}`;
}

const listeners = new Set<() => void>();

function onHashChange() {
  for (const l of listeners) l();
}

function subscribe(cb: () => void) {
  if (listeners.size === 0 && typeof window !== 'undefined') {
    window.addEventListener('hashchange', onHashChange);
  }
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0 && typeof window !== 'undefined') {
      window.removeEventListener('hashchange', onHashChange);
    }
  };
}

/**
 * Read `location.hash` on every render — deliberately, rather than caching it
 * and updating the cache from `hashchange`.
 *
 * Not every hash change announces itself. The OIDC callback lands on
 * `origin + pathname` with **no** fragment (a redirect URI cannot carry one),
 * and `session.ts` restores the route the operator asked for with
 * `history.replaceState` — which fires no `hashchange`. A cache seeded at
 * module load therefore held the callback's empty hash for the life of the
 * page: `#/relays` rendered Broadcasts, and the Relays nav link was then dead
 * too, because its href already matched `location.hash` and clicking it fired
 * no event either. That is every deep link, including the `portalUrl` in a
 * webhook (§4.10).
 *
 * Safe with `useSyncExternalStore`: the snapshot is a string, compared with
 * `Object.is`, so an unchanged hash is an unchanged snapshot.
 */
function getSnapshot(): string {
  return typeof window === 'undefined' ? '' : window.location.hash;
}

/** The current route. Re-renders on back/forward and on any navigation. */
export function useRoute(): Route {
  return parseHash(useSyncExternalStore(subscribe, getSnapshot, getSnapshot));
}
