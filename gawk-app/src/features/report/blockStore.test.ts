// @vitest-environment jsdom
// R100 (docs/103 D17, D18, OD15, OD24): the per-server block list in
// localStorage, its matching, and that it survives a reload.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BLOCKED_KEY,
  isPersonBlocked,
  isStreamBlocked,
  isVoiceBlocked,
  loadBlocks,
  personEntry,
  serverHost,
  serverKey,
  useBlockStore,
} from './blockStore';

const SERVER = 'https://relay.test:4433';
const OTHER = 'https://other.test:4433';

beforeEach(() => {
  localStorage.clear();
  useBlockStore.getState().reload();
});
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('block list', () => {
  it('keys a block by the relay origin and shows its host', () => {
    expect(serverKey('https://relay.test:4433/')).toBe(SERVER);
    expect(serverHost('https://relay.test:4433/')).toBe('relay.test:4433');
  });

  it('keeps a block in localStorage under gawk:blocked and survives a reload', () => {
    const e = useBlockStore.getState().block({
      server: SERVER,
      kind: 'person',
      broadcastIds: ['AB2CD3', 'CAM234', 'AB2CD3'],
      room: 'TuhisRoom',
      participantId: 5,
      voiceSession: 41,
      nickname: 'Otso',
    });
    expect(e.room).toBe('tuhisroom');
    expect(e.broadcastIds).toEqual(['AB2CD3', 'CAM234']);
    const stored = JSON.parse(localStorage.getItem(BLOCKED_KEY)!);
    expect(stored).toHaveLength(1);
    // A new page load reads the same list.
    useBlockStore.setState({ entries: [] });
    useBlockStore.getState().reload();
    expect(useBlockStore.getState().entries).toEqual([e]);
  });

  it('unblocks one entry, and the list is gone from storage when empty', () => {
    const e = useBlockStore.getState().block({ server: SERVER, kind: 'stream', broadcastIds: ['AB2CD3'], nickname: '' });
    useBlockStore.getState().unblock(e.id);
    expect(useBlockStore.getState().entries).toEqual([]);
    expect(localStorage.getItem(BLOCKED_KEY)).toBeNull();
  });

  it('reads a malformed list as nobody blocked, and drops only a bad entry', () => {
    localStorage.setItem(BLOCKED_KEY, '{not json');
    expect(loadBlocks()).toEqual([]);
    const good = { id: 'a', server: SERVER, kind: 'stream', broadcastIds: ['AB2CD3'], nickname: '', at: 1 };
    localStorage.setItem(BLOCKED_KEY, JSON.stringify([good, { id: 'b', kind: 'nope' }]));
    expect(loadBlocks()).toEqual([good]);
  });

  it('survives storage that throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(loadBlocks()).toEqual([]);
    expect(() =>
      useBlockStore.getState().block({ server: SERVER, kind: 'stream', broadcastIds: ['AB2CD3'], nickname: '' }),
    ).not.toThrow();
    // Still blocked for this page, though it can't be remembered.
    expect(isStreamBlocked(useBlockStore.getState().entries, SERVER, 'AB2CD3')).toBe(true);
  });
});

// Review of #1114, round 3: while storage refuses writes, this page's
// blocks are the in-memory list, so a later write never starts from an
// empty or stale stored one.
describe('storage that refuses writes', () => {
  const refuseWrites = () =>
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
  const ids = () => useBlockStore.getState().entries.map((e) => e.broadcastIds[0] ?? e.nickname).sort();
  // Storage takes writes again: the page's list goes in, then is cleared,
  // so the next test starts from nothing.
  afterEach(() => {
    vi.restoreAllMocks();
    useBlockStore.getState().reload();
    localStorage.clear();
  });

  it('keeps every block, and a rename or an Unblock touches only its own', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    refuseWrites();
    const s = useBlockStore.getState();
    s.block({ server: SERVER, kind: 'stream', broadcastIds: ['AAAAAA'], nickname: '' });
    const b = s.block({ server: SERVER, kind: 'stream', broadcastIds: ['BBBBBB'], nickname: '' });
    const p = s.block({ server: SERVER, kind: 'person', broadcastIds: [], room: 'r', participantId: 2, nickname: 'Otso' });
    expect(ids()).toEqual(['AAAAAA', 'BBBBBB', 'Otso']);
    useBlockStore.getState().rename(p.id, 'Otto');
    expect(ids()).toEqual(['AAAAAA', 'BBBBBB', 'Otto']);
    useBlockStore.getState().unblock(b.id);
    expect(ids()).toEqual(['AAAAAA', 'Otto']);
    useBlockStore.getState().reload();
    expect(ids()).toEqual(['AAAAAA', 'Otto']);
  });

  it('when only writing fails, the list does not fall back to what was last stored', () => {
    useBlockStore.getState().block({ server: SERVER, kind: 'stream', broadcastIds: ['AAAAAA'], nickname: '' });
    refuseWrites();
    useBlockStore.getState().block({ server: SERVER, kind: 'stream', broadcastIds: ['BBBBBB'], nickname: '' });
    useBlockStore.getState().block({ server: SERVER, kind: 'stream', broadcastIds: ['CCCCCC'], nickname: '' });
    expect(ids()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']);
  });
});

// Review of #1114, round 2: another tab's change (a block, an Unblock)
// survives this tab's next write, and shows here without a reload.
describe('more than one tab', () => {
  const other = (entries: unknown[]) => localStorage.setItem(BLOCKED_KEY, JSON.stringify(entries));

  it('a write here keeps a block another tab made meanwhile', () => {
    const mine = useBlockStore.getState().block({ server: SERVER, kind: 'person', broadcastIds: [], room: 'r', participantId: 2, nickname: 'Otso' });
    const theirs = { server: SERVER, kind: 'stream', broadcastIds: ['ZZZ999'], nickname: '', id: 'other-tab', at: 1 };
    other([...loadBlocks(), theirs]);
    useBlockStore.getState().rename(mine.id, 'Otto');
    expect(loadBlocks().map((e) => e.id).sort()).toEqual([mine.id, 'other-tab'].sort());
    expect(loadBlocks().find((e) => e.id === mine.id)?.nickname).toBe('Otto');
  });

  it('an Unblock in another tab does not come back with a write here', () => {
    const a = useBlockStore.getState().block({ server: SERVER, kind: 'stream', broadcastIds: ['AAAAAA'], nickname: '' });
    const b = useBlockStore.getState().block({ server: SERVER, kind: 'stream', broadcastIds: ['BBBBBB'], nickname: '' });
    other(loadBlocks().filter((e) => e.id !== a.id));
    useBlockStore.getState().rename(b.id, 'x');
    expect(loadBlocks().map((e) => e.id)).toEqual([b.id]);
  });

  it('another tab’s change shows here on its storage event', () => {
    other([{ server: SERVER, kind: 'stream', broadcastIds: ['ZZZ999'], nickname: '', id: 'other-tab', at: 1 }]);
    window.dispatchEvent(new StorageEvent('storage', { key: BLOCKED_KEY }));
    expect(useBlockStore.getState().entries.map((e) => e.id)).toEqual(['other-tab']);
  });
});

describe('matching (D18)', () => {
  it('matches only the server, room and IDs that were seen (OD15)', () => {
    const s = useBlockStore.getState();
    s.block({ server: SERVER, kind: 'person', broadcastIds: ['AB2CD3'], room: 'tuhisroom', participantId: 5, voiceSession: 41, nickname: 'Otso' });
    s.block({ server: SERVER, kind: 'person', broadcastIds: [], room: 'tuhisroom', voiceSession: 77, nickname: 'Mumbler' });
    const entries = useBlockStore.getState().entries;
    // The stream and the person, on this server only.
    expect(isStreamBlocked(entries, SERVER, 'AB2CD3')).toBe(true);
    expect(isStreamBlocked(entries, OTHER, 'AB2CD3')).toBe(false);
    expect(isStreamBlocked(entries, SERVER, 'NEW234')).toBe(false);
    expect(isPersonBlocked(entries, SERVER, 'TuhisRoom', 5, 'Otso')).toBe(true);
    expect(isPersonBlocked(entries, SERVER, 'otherroom', 5, 'Otso')).toBe(false);
    // A rejoin under a new participant ID is not blocked.
    expect(isPersonBlocked(entries, SERVER, 'TuhisRoom', 6, 'Otso')).toBe(false);
    // Voice: by participant, or by a native user's session and name.
    expect(isVoiceBlocked(entries, SERVER, 'tuhisroom', { session: 99, participantId: 5, name: 'Otso [web]' }, 'Otso')).toBe(true);
    expect(isVoiceBlocked(entries, SERVER, 'tuhisroom', { session: 77, participantId: 0, name: 'Mumbler' })).toBe(true);
    expect(isVoiceBlocked(entries, SERVER, 'tuhisroom', { session: 78, participantId: 0, name: 'Mumbler' })).toBe(false);
    expect(personEntry(entries, SERVER, 'tuhisroom', { voiceSession: 77, name: 'Mumbler' })?.nickname).toBe('Mumbler');
  });

  // Participant IDs restart at 1 whenever the room starts on a pod (a relay
  // restart, a failover, a recreated static room) and Mumble sessions when
  // murmur restarts, so an ID alone can name a stranger later. A person
  // block needs the ID and the nickname it was made with.
  it('does not hide a stranger who later holds the same ID', () => {
    const s = useBlockStore.getState();
    s.block({ server: SERVER, kind: 'person', broadcastIds: ['AB2CD3'], room: 'tuhisroom', participantId: 5, voiceSession: 41, nickname: 'Otso' });
    s.block({ server: SERVER, kind: 'person', broadcastIds: [], room: 'tuhisroom', voiceSession: 77, nickname: 'Mumbler' });
    const entries = useBlockStore.getState().entries;
    expect(isPersonBlocked(entries, SERVER, 'tuhisroom', 5, 'Aino')).toBe(false);
    expect(isVoiceBlocked(entries, SERVER, 'tuhisroom', { session: 12, participantId: 5, name: 'Aino [web]' }, 'Aino')).toBe(false);
    expect(isVoiceBlocked(entries, SERVER, 'tuhisroom', { session: 77, participantId: 0, name: 'Someone' })).toBe(false);
    // A gawk participant's own voice session is theirs only through the ID.
    expect(isVoiceBlocked(entries, SERVER, 'tuhisroom', { session: 41, participantId: 0, name: 'Otso' })).toBe(false);
    expect(personEntry(entries, SERVER, 'tuhisroom', { participantId: 5, name: 'Aino' })).toBeNull();
    expect(personEntry(entries, SERVER, 'tuhisroom', { voiceSession: 77, name: 'Someone' })).toBeNull();
    expect(personEntry(entries, SERVER, 'tuhisroom', { participantId: 5, name: 'Otso' })?.nickname).toBe('Otso');
    // Their stream still matches on its own: a resumed broadcast keeps its ID.
    expect(isStreamBlocked(entries, SERVER, 'AB2CD3')).toBe(true);
  });

  it('a standalone Unblock lifts every entry naming the stream', () => {
    const s = useBlockStore.getState();
    s.block({ server: SERVER, kind: 'stream', broadcastIds: ['AB2CD3'], nickname: '' });
    s.block({ server: OTHER, kind: 'stream', broadcastIds: ['AB2CD3'], nickname: '' });
    useBlockStore.getState().unblockStream(SERVER, 'AB2CD3');
    const entries = useBlockStore.getState().entries;
    expect(isStreamBlocked(entries, SERVER, 'AB2CD3')).toBe(false);
    expect(isStreamBlocked(entries, OTHER, 'AB2CD3')).toBe(true);
  });
});
