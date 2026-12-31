import { describe, expect, it } from 'vitest';
import { hashWithPathKeepingQuery, hashWithoutParam, parseRoute } from './routing';

const noQuery = { relay: null, certHashes: [], droppedParams: [] };

describe('parseRoute', () => {
  it('maps the root variants to landing', () => {
    for (const h of ['', '#', '#/', '#//']) {
      expect(parseRoute(h)).toEqual({ view: 'landing', ...noQuery });
    }
  });

  it('maps #/broadcast to the production broadcaster', () => {
    expect(parseRoute('#/broadcast')).toEqual({ view: 'broadcaster', room: null, nick: null, desktop: false, ...noQuery });
  });

  it('carries a ?room= code on #/broadcast as typed, and ignores a malformed one', () => {
    expect(parseRoute('#/broadcast?room=vip-k3q7xzmw2p')).toEqual({
      view: 'broadcaster',
      room: 'vip-k3q7xzmw2p',
      nick: null, desktop: false,
      ...noQuery,
    });
    expect(parseRoute('#/broadcast?room=AB2CD3&relay=https://relay.example.com')).toEqual({
      view: 'broadcaster',
      room: 'AB2CD3',
      nick: null, desktop: false,
      relay: 'https://relay.example.com',
      certHashes: [],
      droppedParams: [],
    });
    for (const bad of ['', 'ab', 'no spaces', 'a/b', 'x'.repeat(64)]) {
      expect(parseRoute(`#/broadcast?room=${encodeURIComponent(bad)}`)).toEqual({
        view: 'broadcaster',
        room: null,
      nick: null, desktop: false,
        ...noQuery,
      });
    }
    // Only the broadcast route reads it.
    expect(parseRoute('#/view/AB2CD3?room=vip')).toEqual({ view: 'viewer', broadcastId: 'AB2CD3', ...noQuery });
  });

  it('maps #/terms to the terms surface (R23)', () => {
    expect(parseRoute('#/terms')).toEqual({ view: 'terms' });
    // Trailing-slash normalization, same as the other routes.
    expect(parseRoute('#/terms/')).toEqual({ view: 'terms' });
    // R100 (docs/103 §5.6).
    expect(parseRoute('#/blocked')).toEqual({ view: 'blocked' });
  });

  it('maps #/view/<valid-id> to the viewer, uppercasing the id', () => {
    expect(parseRoute('#/view/AB2CD3')).toEqual({ view: 'viewer', broadcastId: 'AB2CD3', ...noQuery });
    expect(parseRoute('#/view/ab2cd3')).toEqual({ view: 'viewer', broadcastId: 'AB2CD3', ...noQuery });
  });

  it('redirects #/view with no id to home', () => {
    expect(parseRoute('#/view')).toEqual({ view: 'redirect', to: '#/' });
    expect(parseRoute('#/view/')).toEqual({ view: 'redirect', to: '#/' });
  });

  it('redirects an invalid id (wrong length or bad chars) to home', () => {
    expect(parseRoute('#/view/ABC')).toEqual({ view: 'redirect', to: '#/' }); // too short
    expect(parseRoute('#/view/ABCDEFG')).toEqual({ view: 'redirect', to: '#/' }); // too long
    expect(parseRoute('#/view/AB0CD1')).toEqual({ view: 'redirect', to: '#/' }); // 0 and 1 excluded
  });

  it('maps the debug tree', () => {
    expect(parseRoute('#/debug')).toEqual({ view: 'debug-index' });
    expect(parseRoute('#/debug/broadcast')).toEqual({ view: 'debug-broadcast' });
    expect(parseRoute('#/debug/view')).toEqual({ view: 'debug-view' });
    expect(parseRoute('#/debug/loopback')).toEqual({ view: 'debug-loopback' });
    expect(parseRoute('#/debug/camera')).toEqual({ view: 'debug-camera' });
    expect(parseRoute('#/debug/merge')).toEqual({ view: 'debug-merge' });
  });

  it('keeps the debug viewer on its own route when it appends an id', () => {
    // ViewPage syncs #/debug/view/<id>; it must stay in the debug viewer, not
    // fall through to the production viewer or a redirect.
    expect(parseRoute('#/debug/view/AB2CD3')).toEqual({ view: 'debug-view' });
  });

  it('redirects unknown routes to home', () => {
    expect(parseRoute('#/nope')).toEqual({ view: 'redirect', to: '#/' });
    expect(parseRoute('#/debug/nope')).toEqual({ view: 'redirect', to: '#/' });
  });
});

// The ?relay= grammar on both production routes. The query is split off
// before path matching, so a query never changes which route matches, only
// what rides along with it.
describe('parseRoute ?relay=', () => {
  it('carries a valid relay on the viewer route, normalized', () => {
    expect(parseRoute('#/view/AB2CD3?relay=https%3A%2F%2FRelay.Example.com%3A4433%2F')).toEqual({
      view: 'viewer',
      broadcastId: 'AB2CD3',
      relay: 'https://relay.example.com:4433',
      certHashes: [],
      droppedParams: [],
    });
  });

  it('carries a valid relay on the broadcast route', () => {
    expect(parseRoute('#/broadcast?relay=https://relay.example.com:4433')).toEqual({
      view: 'broadcaster',
      room: null,
      nick: null, desktop: false,
      relay: 'https://relay.example.com:4433',
      certHashes: [],
      droppedParams: [],
    });
  });

  it('drops an invalid relay value into the quiet note, never fatal (D7)', () => {
    for (const bad of [
      'http://insecure.example',
      'not a url',
      'https://user:pw@relay.example.com',
      'https://relay.example.com/path',
    ]) {
      expect(parseRoute(`#/view/AB2CD3?relay=${encodeURIComponent(bad)}`)).toEqual({
        view: 'viewer',
        broadcastId: 'AB2CD3',
        relay: null,
        certHashes: [],
        droppedParams: ['relay'],
      });
    }
  });

  it('reads ?desktop=1 on the broadcast route only, and only the value 1 (R67 D9)', () => {
    expect(parseRoute('#/broadcast?room=vip-qy346he235&desktop=1')).toEqual({
      view: 'broadcaster',
      room: 'vip-qy346he235',
      nick: null,
      desktop: true,
      ...noQuery,
    });
    expect(parseRoute('#/broadcast?desktop=1')).toMatchObject({ view: 'broadcaster', desktop: true });
    for (const other of ['0', 'true', 'yes', '', '11']) {
      expect(parseRoute(`#/broadcast?desktop=${other}`)).toMatchObject({ view: 'broadcaster', desktop: false });
    }
    expect(parseRoute('#/room/AB2CD3?desktop=1')).not.toHaveProperty('desktop');
  });

  it('ignores unknown parameters silently (left for the R26 grammar)', () => {
    expect(parseRoute('#/broadcast?start=1&res=720')).toEqual({
      view: 'broadcaster',
      room: null,
      nick: null, desktop: false,
      ...noQuery,
    });
  });

  it('a query on a non-producing route changes nothing', () => {
    expect(parseRoute('#/terms?relay=https://x.example')).toEqual({ view: 'terms' });
  });

  it('carries ?relay= on the landing route (R74: the standalone PoP join link)', () => {
    expect(parseRoute('#/?relay=https://x.example')).toEqual({
      view: 'landing',
      relay: 'https://x.example',
      certHashes: [],
      droppedParams: [],
    });
    expect(parseRoute('#?relay=nope')).toEqual({
      view: 'landing',
      relay: null,
      certHashes: [],
      droppedParams: ['relay'],
    });
  });

  it('an invalid id still redirects, query or not', () => {
    expect(parseRoute('#/view/ABC?relay=https://relay.example.com')).toEqual({
      view: 'redirect',
      to: '#/',
    });
  });
});

// R74 (docs/76 §6.1 item 5, OD12): `certHash=` is pinning data accepted only
// beside a `relay=` whose host is an IP literal in a private range.
const H1 = '00'.repeat(32);
const H2 = 'ab'.repeat(32);

describe('parseRoute ?certHash= (R74)', () => {
  const landing = (q: string) => parseRoute(`#/?${q}`);

  it('accepts one or two lowercase hashes beside a private IPv4 literal', () => {
    for (const host of ['10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.254', '192.168.1.20']) {
      expect(landing(`relay=https://${host}:4433&certHash=${H1},${H2}`)).toEqual({
        view: 'landing',
        relay: `https://${host}:4433`,
        certHashes: [H1, H2],
        droppedParams: [],
      });
    }
    expect(landing(`relay=https://192.168.1.20:4433&certHash=${H1}`)).toMatchObject({ certHashes: [H1] });
  });

  it('accepts a hash beside an fc00::/7 IPv6 literal', () => {
    for (const host of ['[fd12:3456::1]', '[fc00::1]', '[FDFF::2]']) {
      const r = landing(`relay=https://${host}:4433&certHash=${H1}`);
      expect(r).toMatchObject({ certHashes: [H1], droppedParams: [] });
    }
  });

  it('carries the hashes on every route that takes ?relay=', () => {
    const q = `relay=https://192.168.1.20:4433&certHash=${H1}`;
    for (const h of [`#/view/AB2CD3?${q}`, `#/broadcast?${q}`, `#/room/AB2CD3?${q}`, `#/join/AB2CD3?${q}`]) {
      expect(parseRoute(h)).toMatchObject({ relay: 'https://192.168.1.20:4433', certHashes: [H1], droppedParams: [] });
    }
  });

  it('drops the hash beside a public host, a public literal or a non-private range', () => {
    for (const host of [
      'relay.example.com',
      '8.8.8.8',
      '172.15.0.1',
      '172.32.0.1',
      '192.169.0.1',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.1.1',
      '[2001:db8::1]',
      '[fe80::1]',
      '[::1]',
      '[::ffff:192.168.1.20]',
      // A hostname that merely looks like a private address.
      '192.168.1.20.nip.io',
    ]) {
      expect(landing(`relay=https://${host}:4433&certHash=${H1}`)).toMatchObject({
        relay: expect.any(String),
        certHashes: [],
        droppedParams: ['certHash'],
      });
    }
  });

  it('drops the hash with no relay, or beside an invalid relay', () => {
    expect(landing(`certHash=${H1}`)).toEqual({
      view: 'landing',
      relay: null,
      certHashes: [],
      droppedParams: ['certHash'],
    });
    expect(landing(`relay=http://192.168.1.20&certHash=${H1}`)).toEqual({
      view: 'landing',
      relay: null,
      certHashes: [],
      droppedParams: ['relay', 'certHash'],
    });
  });

  it('drops a malformed hash list whole', () => {
    for (const bad of [
      '',
      H2.toUpperCase(),
      H1.slice(2),
      `${H1}00`,
      `${H1},`,
      `,${H1}`,
      `${H1},${H2},${H1}`,
      `${H1} ,${H2}`,
      'zz'.repeat(32),
    ]) {
      expect(landing(`relay=https://192.168.1.20:4433&certHash=${encodeURIComponent(bad)}`)).toMatchObject({
        relay: 'https://192.168.1.20:4433',
        certHashes: [],
        droppedParams: ['certHash'],
      });
    }
  });

  it('collapses a repeated hash to one', () => {
    expect(landing(`relay=https://192.168.1.20:4433&certHash=${H1},${H1}`)).toMatchObject({
      certHashes: [H1],
      droppedParams: [],
    });
  });
});

describe('parseRoute rooms (R42)', () => {
  it('maps #/room/<slug> to the room view, keeping the code as typed', () => {
    expect(parseRoute('#/room/TuhisRoom')).toEqual({
      view: 'room',
      code: 'TuhisRoom',
      grant: null,
      nick: null,
      ...noQuery,
    });
    expect(parseRoute('#/room/ab2cd3/')).toEqual({ view: 'room', code: 'ab2cd3', grant: null, nick: null, ...noQuery });
  });

  it('carries ?relay= and the one-shot ?rt= grant on a room link', () => {
    expect(parseRoute('#/room/AB2CD3?rt=0011&relay=https://relay.example.com:4433')).toEqual({
      view: 'room',
      code: 'AB2CD3',
      grant: '0011',
      nick: null,
      relay: 'https://relay.example.com:4433',
      certHashes: [],
      droppedParams: [],
    });
    expect(parseRoute('#/room/AB2CD3?rt=')).toEqual({ view: 'room', code: 'AB2CD3', grant: null, nick: null, ...noQuery });
  });

  it('carries a ?nick= prefill on a room link and on #/broadcast, sanitized like a typed nickname', () => {
    expect(parseRoute('#/room/AB2CD3?nick=Tuhis')).toEqual({
      view: 'room',
      code: 'AB2CD3',
      grant: null,
      nick: 'Tuhis',
      ...noQuery,
    });
    expect(parseRoute('#/broadcast?room=AB2CD3&nick=%20Big%20%20%20Tuhis%20')).toEqual({
      view: 'broadcaster',
      room: 'AB2CD3',
      nick: 'Big Tuhis', desktop: false,
      ...noQuery,
    });
    expect(parseRoute('#/broadcast?nick=solo')).toEqual({ view: 'broadcaster', room: null, nick: 'solo', desktop: false, ...noQuery });
    // Bounded to the wire limit (bytes, whole characters).
    const long = parseRoute(`#/room/AB2CD3?nick=${encodeURIComponent('ä'.repeat(40))}`);
    expect(long.view === 'room' && long.nick !== null).toBe(true);
    expect(new TextEncoder().encode(long.view === 'room' ? (long.nick ?? '') : '').length).toBeLessThanOrEqual(32);
    // Empty or whitespace-only is absent.
    for (const blank of ['', '%20%20']) {
      expect(parseRoute(`#/room/AB2CD3?nick=${blank}`)).toEqual({
        view: 'room',
        code: 'AB2CD3',
        grant: null,
        nick: null,
        ...noQuery,
      });
    }
    // Routes without a nickname ignore it.
    expect(parseRoute('#/view/AB2CD3?nick=x')).toEqual({ view: 'viewer', broadcastId: 'AB2CD3', ...noQuery });
  });

  it('redirects a malformed room code home', () => {
    expect(parseRoute('#/room')).toEqual({ view: 'redirect', to: '#/' });
    expect(parseRoute('#/room/')).toEqual({ view: 'redirect', to: '#/' });
    expect(parseRoute('#/room/ab')).toEqual({ view: 'redirect', to: '#/' });
    expect(parseRoute('#/room/has%20space')).toEqual({ view: 'redirect', to: '#/' });
  });

  it('maps #/join/<code> for broadcast-alphabet codes only, uppercased', () => {
    expect(parseRoute('#/join/ab2cd3')).toEqual({ view: 'join', code: 'AB2CD3', ...noQuery });
    expect(parseRoute('#/join/AB2CD3?relay=https://relay.example.com:4433')).toEqual({
      view: 'join',
      code: 'AB2CD3',
      relay: 'https://relay.example.com:4433',
      certHashes: [],
      droppedParams: [],
    });
    // A static slug is link-only: the join box refuses it.
    expect(parseRoute('#/join/TuhisRoom')).toEqual({ view: 'redirect', to: '#/' });
    expect(parseRoute('#/join')).toEqual({ view: 'redirect', to: '#/' });
  });
});

describe('hashWithoutParam with a grant', () => {
  it('strips only rt, keeping the path and every other parameter', () => {
    expect(hashWithoutParam('#/room/AB2CD3?rt=abc', 'rt')).toBe('#/room/AB2CD3');
    expect(hashWithoutParam('#/room/AB2CD3?rt=abc&relay=https%3A%2F%2Fx.example', 'rt')).toBe(
      '#/room/AB2CD3?relay=https%3A%2F%2Fx.example',
    );
    expect(hashWithoutParam('#/room/AB2CD3?relay=https%3A%2F%2Fx.example', 'rt')).toBe(
      '#/room/AB2CD3?relay=https%3A%2F%2Fx.example',
    );
    expect(hashWithoutParam('#/room/AB2CD3', 'rt')).toBe('#/room/AB2CD3');
  });
});

describe('hashWithoutParam', () => {
  it('strips the named parameter only', () => {
    expect(hashWithoutParam('#/broadcast?room=vip-abc', 'room')).toBe('#/broadcast');
    expect(hashWithoutParam('#/broadcast?room=vip-abc&relay=https%3A%2F%2Fx.example', 'room')).toBe(
      '#/broadcast?relay=https%3A%2F%2Fx.example',
    );
    expect(hashWithoutParam('#/broadcast', 'room')).toBe('#/broadcast');
  });
});

// R33 (docs/83 §5.4, OD10): the OBS page takes the broadcaster's query.
describe('parseRoute #/broadcast/obs (R33)', () => {
  it('maps #/broadcast/obs (and a trailing slash) to the OBS page', () => {
    expect(parseRoute('#/broadcast/obs')).toEqual({ view: 'broadcaster-obs', forRoom: null, ...noQuery });
    expect(parseRoute('#/broadcast/obs/')).toEqual({ view: 'broadcaster-obs', forRoom: null, ...noQuery });
  });

  it('carries a valid relay like the broadcast route, normalized', () => {
    expect(parseRoute('#/broadcast/obs?relay=https%3A%2F%2FRelay.Example.com%3A4433%2F')).toEqual({
      view: 'broadcaster-obs',
      forRoom: null,
      relay: 'https://relay.example.com:4433',
      certHashes: [],
      droppedParams: [],
    });
  });

  it('drops an invalid relay into the quiet note, never fatal', () => {
    expect(parseRoute('#/broadcast/obs?relay=not%20a%20url')).toEqual({
      view: 'broadcaster-obs',
      forRoom: null,
      relay: null,
      certHashes: [],
      droppedParams: ['relay'],
    });
  });

  it('takes certHash pins beside a private-literal relay, as the broadcast route does', () => {
    const h = 'a'.repeat(64);
    expect(parseRoute(`#/broadcast/obs?relay=https://192.168.1.20:4433&certHash=${h}`)).toEqual({
      view: 'broadcaster-obs',
      forRoom: null,
      relay: 'https://192.168.1.20:4433',
      certHashes: [h],
      droppedParams: [],
    });
  });

  // R99 (docs/102 D8, D9).
  it('reads ?for= as the room waiting for a key, and ignores a malformed one', () => {
    expect(parseRoute('#/broadcast/obs?for=K7XQ2P')).toEqual({ view: 'broadcaster-obs', forRoom: 'K7XQ2P', ...noQuery });
    expect(parseRoute('#/broadcast/obs?for=not%20a%20code!')).toEqual({ view: 'broadcaster-obs', forRoom: null, ...noQuery });
  });

  it('maps #/broadcast/obs/room to the OBS room starter, with the query', () => {
    expect(parseRoute('#/broadcast/obs/room')).toEqual({ view: 'obs-room', ...noQuery });
  });

  it('sends anything else under /broadcast/ home', () => {
    expect(parseRoute('#/broadcast/obsx')).toEqual({ view: 'redirect', to: '#/' });
    expect(parseRoute('#/broadcast/obs/more')).toEqual({ view: 'redirect', to: '#/' });
  });
});

describe('hashWithPathKeepingQuery', () => {
  it('swaps the path and keeps the query verbatim', () => {
    expect(hashWithPathKeepingQuery('#/broadcast/obs?relay=https%3A%2F%2Fx.example', '/broadcast')).toBe(
      '#/broadcast?relay=https%3A%2F%2Fx.example',
    );
    expect(hashWithPathKeepingQuery('#/broadcast', '/broadcast/obs')).toBe('#/broadcast/obs');
    expect(hashWithPathKeepingQuery('', '/broadcast')).toBe('#/broadcast');
  });
});

// R91 (docs/95 D5): starting a call.
describe('parseRoute #/call (R91)', () => {
  it('maps #/call to the call view, with or without a trailing slash', () => {
    expect(parseRoute('#/call')).toMatchObject({ view: 'call', relay: null, certHashes: [] });
    expect(parseRoute('#/call/')).toMatchObject({ view: 'call' });
  });

  it('carries ?relay= and its pins, as every route that dials does', () => {
    const H = 'ab'.repeat(32);
    expect(parseRoute(`#/call?relay=https://192.168.1.20:4433&certHash=${H}`)).toMatchObject({
      view: 'call',
      relay: 'https://192.168.1.20:4433',
      certHashes: [H],
      droppedParams: [],
    });
  });

  it('nothing below #/call is a route', () => {
    expect(parseRoute('#/call/AB2CD3')).toEqual({ view: 'redirect', to: '#/' });
  });
});
