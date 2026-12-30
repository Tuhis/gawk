// @vitest-environment jsdom
// The Broadcasts view by room, and its "Just now" line (R103, docs/106 §6).
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BroadcastsView } from './BroadcastsView.tsx';
import type { Broadcast, BroadcastRoom, BroadcastsPage } from '../api/types.ts';
import { contentFlag, HEALTHY } from '../testing/flags.ts';
import { json, renderWithSession, stubSession } from '../testing/harness.tsx';

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function broadcast(id: string, over: Partial<Broadcast> = {}): Broadcast {
  return {
    id,
    key: `key-${id}`,
    publisherActive: true,
    publisherRemoteIp: '203.0.113.7',
    startedAt: new Date(Date.now() - 3_600_000).toISOString(),
    viewersGlobal: 1,
    pods: [],
    banState: { banned: false, ban: null },
    ...over,
  };
}

function room(name: string, over: Partial<BroadcastRoom> = {}): BroadcastRoom {
  return { name, code: name, kind: 'static', key: `rk-${name}`, live: true, participants: [], ...over };
}

function people(...names: string[]): BroadcastRoom['participants'] {
  return names.map((nickname, i) => ({
    id: i,
    nickname,
    clientKind: 'native',
    streaming: false,
    speaking: false,
  }));
}

function mount(page: Partial<BroadcastsPage>, events: () => Response = () => json({ events: [] }), roomsView = true) {
  const session = stubSession((path) => {
    if (path === 'api/v1/broadcasts') return json(page);
    if (path.startsWith('api/v1/events')) return events();
    if (path.startsWith('api/v1/content-flags')) return json({ contentFlags: [], nextAfterId: null, screening: HEALTHY });
    return json({});
  });
  renderWithSession(
    <BroadcastsView killCooldownSeconds={600} refreshMs={0} screening rooms={roomsView} />,
    session,
  );
  return session;
}

const headings = () => screen.queryAllByRole('rowheader').map((h) => h.querySelector('strong')?.textContent);
/** Every heading and broadcast ID, top to bottom. */
const order = () =>
  [...document.querySelectorAll('tbody strong, tbody code')]
    .map((e) => e.textContent ?? '')
    .filter((t) => /^(Outside rooms|Room unknown|Friday squad|wed|[A-Z]{3}\d{3})$/.test(t));

const FRIDAY = room('friday', { displayName: 'Friday squad', participants: people('Mika', 'Alice') });

describe('grouping by room', () => {
  const page = {
    broadcasts: [
      broadcast('AAA111', { room: 'wed' }),
      broadcast('BBB222'),
      broadcast('CCC333', { room: 'friday' }),
    ],
    rooms: [FRIDAY, room('wed', { kind: 'dynamic', participants: people('Otso') })],
  };

  it('puts the loose streams first, then the rooms in the server’s order', async () => {
    mount(page);
    await screen.findByText('AAA111');
    expect(order()).toEqual(['Outside rooms', 'BBB222', 'Friday squad', 'CCC333', 'wed', 'AAA111']);
  });

  it('says who is in each room and links to it', async () => {
    mount(page);
    expect(await screen.findByText('2 people: Alice, Mika')).toBeTruthy();
    expect(screen.getByText('1 person: Otso')).toBeTruthy();
    const links = screen.getAllByText('Room').map((a) => a.getAttribute('href'));
    expect(links).toEqual(['#/rooms?key=rk-friday', '#/rooms?key=rk-wed']);
  });

  it('links to no room where the deployment has no Rooms view', async () => {
    mount(page, undefined, false);
    await screen.findByText('AAA111');
    expect(screen.queryByText('Room')).toBeNull();
  });

  it('cuts a long list of people', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
    mount({ broadcasts: [broadcast('AAA111', { room: 'friday' })], rooms: [{ ...FRIDAY, participants: people(...names) }] });
    expect(await screen.findByText('10 people: a, b, c, d, e, f, g, h and 2 more')).toBeTruthy();
  });

  it('hides the groups the filter leaves empty', async () => {
    mount(page);
    await screen.findByText('AAA111');
    fireEvent.change(screen.getByLabelText('Filter broadcasts'), { target: { value: 'ccc' } });
    expect(order()).toEqual(['Friday squad', 'CCC333']);
  });

  it('is one plain table, with no control, when no stream is in a room', async () => {
    mount({ broadcasts: [broadcast('AAA111')], rooms: [], roomsKnown: true });
    await screen.findByText('AAA111');
    expect(headings()).toEqual([]);
    expect(screen.queryByText('By room')).toBeNull();
  });

  it('keeps a flagged stream above every group, once, whatever the filter', async () => {
    mount({
      broadcasts: [
        broadcast('AAA111'),
        broadcast('CCC333', { room: 'friday', contentFlag: contentFlag({ broadcastId: 'CCC333' }) }),
        broadcast('DDD444', { room: 'friday' }),
      ],
      rooms: [FRIDAY],
    });
    await screen.findByText('AAA111');
    expect(order()).toEqual(['CCC333', 'Outside rooms', 'AAA111', 'Friday squad', 'DDD444']);
    expect(screen.getByText('in room Friday squad')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filter broadcasts'), { target: { value: 'aaa' } });
    expect(order()).toEqual(['CCC333', 'Outside rooms', 'AAA111']);
  });
});

describe('what is not known (D4)', () => {
  it('says so when a room’s pod did not answer', async () => {
    mount({
      broadcasts: [broadcast('AAA111', { room: 'friday' })],
      rooms: [{ ...FRIDAY, live: false, participants: undefined }],
      podsResolved: 2,
      podsAnswered: 1,
    });
    expect(await screen.findByText('people unknown')).toBeTruthy();
    expect(screen.queryByText(/nobody/)).toBeNull();
  });

  it('never calls a stream outside when its room could not be told', async () => {
    mount({ broadcasts: [broadcast('AAA111')], rooms: [], roomsKnown: false });
    await screen.findByText('AAA111');
    expect(headings()).toEqual(['Room unknown']);
  });
});

describe('the layout choice (D9)', () => {
  const page = { broadcasts: [broadcast('AAA111', { room: 'friday' })], rooms: [FRIDAY] };

  it('switches to one list, and remembers it', async () => {
    mount(page);
    fireEvent.click(await screen.findByLabelText('One list'));
    expect(headings()).toEqual([]);
    expect(screen.getByText('in room Friday squad')).toBeTruthy();
    cleanup();
    mount(page);
    await screen.findByText('AAA111');
    expect(headings()).toEqual([]);
    fireEvent.click(screen.getByLabelText('By room'));
    expect(headings()).toEqual(['Friday squad']);
  });

  it('works, by room, where storage is blocked', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    mount(page);
    await screen.findByText('AAA111');
    expect(headings()).toEqual(['Friday squad']);
    fireEvent.click(screen.getByLabelText('One list'));
    expect(headings()).toEqual([]);
  });
});

describe('the new badge (D8)', () => {
  it('marks what started in the last ten minutes', async () => {
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    mount({ broadcasts: [broadcast('AAA111', { startedAt: ago(9) }), broadcast('BBB222', { startedAt: ago(11) })] });
    const fresh = (await screen.findByText('AAA111')).closest('tr') as HTMLElement;
    expect(within(fresh).getByText('new')).toBeTruthy();
    expect(screen.getAllByText('new')).toHaveLength(1);
  });

  it('marks nothing when only an edge pod answered: its age is the edge’s own', async () => {
    const startedAt = new Date().toISOString();
    const pod = { pod: 'relay-1', viewersLocal: 0 };
    mount({
      broadcasts: [
        broadcast('AAA111', { startedAt, pods: [{ ...pod, role: 'edge' }] }),
        broadcast('BBB222', { startedAt, pods: [{ ...pod, role: 'edge' }, { ...pod, role: 'origin' }] }),
      ],
    });
    const edgeOnly = (await screen.findByText('AAA111')).closest('tr') as HTMLElement;
    expect(within(edgeOnly).queryByText('new')).toBeNull();
    expect(screen.getAllByText('new')).toHaveLength(1);
  });
});

describe('Just now (D5)', () => {
  const event = (id: number, summary: string, minutesAgo: number) => ({
    id,
    type: 'room.participant_joined',
    category: 'activity',
    actor: 'system',
    occurredAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    summary,
  });
  const page = (state?: 'ok' | 'behind' | 'unknown') => ({
    broadcasts: [broadcast('AAA111')],
    ...(state ? { activity: { state } } : {}),
  });
  const WARNING = 'Recent events may be missing.';

  it('shows the last quarter of an hour of starts, ends, joins and departures', async () => {
    const session = mount(page('ok'), () => json({ events: [event(2, 'Pekka joined room Friday', 1), event(1, 'old news', 20)] }));
    expect(await screen.findByText(/Pekka joined room Friday/)).toBeTruthy();
    expect(screen.queryByText(/old news/)).toBeNull();
    expect(screen.queryByText(WARNING)).toBeNull();
    const asked = new URLSearchParams(session.calls.find((c) => c.path.startsWith('api/v1/events'))?.path.split('?')[1]);
    expect(asked.get('category')).toBe('activity');
    expect(asked.getAll('type')).toEqual([
      'broadcast.started',
      'broadcast.ended',
      'room.opened',
      'room.participant_joined',
      'room.participant_left',
    ]);
  });

  it('says a quiet feed is quiet', async () => {
    mount(page('ok'));
    expect(await screen.findByText('Nothing in the last 15 minutes.')).toBeTruthy();
  });

  it.each(['behind', 'unknown'] as const)('warns, and never says quiet, when the feed is %s', async (state) => {
    mount(page(state));
    expect(await screen.findByText(WARNING)).toBeTruthy();
    expect(screen.queryByText(/Nothing in the last/)).toBeNull();
  });

  it('warns when the events cannot be read', async () => {
    mount(page('ok'), () => json({ error: { code: 'internal', message: 'no' } }, 500));
    expect(await screen.findByText(WARNING)).toBeTruthy();
  });

  it('is absent, and asks for nothing, without an event bus', async () => {
    const session = mount(page());
    await screen.findByText('AAA111');
    await waitFor(() => expect(session.calls.length).toBeGreaterThan(0));
    expect(screen.queryByText('Just now')).toBeNull();
    expect(session.calls.some((c) => c.path.startsWith('api/v1/events'))).toBe(false);
  });
});
