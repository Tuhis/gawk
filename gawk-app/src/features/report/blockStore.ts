// R100 (docs/103 D17, D18, OD13–OD15, OD24): who this browser blocked. A
// local list per server in localStorage under `gawk:blocked`, never sent
// anywhere and never pruned. A block covers only the IDs that were seen
// (OD15): a person's broadcast IDs, their participant ID in that room, and
// their voice session. Someone who starts a new broadcast or rejoins under a
// new session isn't blocked.
//
// The web client sees no home epoch, and participant IDs restart at 1
// whenever the room starts on a pod (a relay restart, a failover, a
// recreated static room), as Mumble sessions do when murmur restarts. So a
// person's entry matches by the room's code, the ID and the nickname it was
// made with: an ID alone would later name a stranger. Their broadcast IDs
// still match on their own.

import { create } from 'zustand';
import { readStored, writeStored } from '../../lib/storage';
import type { VoiceRosterEntry } from '../../transport/wire';

export const BLOCKED_KEY = 'gawk:blocked';

export type BlockKind = 'stream' | 'person';

export interface BlockEntry {
  // This entry's own handle, for Unblock.
  id: string;
  // The relay's origin (serverKey).
  server: string;
  kind: BlockKind;
  // Every broadcast ID of theirs that was seen: a stream's own, or a
  // person's stream and camera.
  broadcastIds: string[];
  // A person in a room: the room's code (lower case) and their participant
  // ID there. Absent for a stream, and for a native Mumble user.
  room?: string;
  participantId?: number;
  // Their voice roster session, when they were in voice.
  voiceSession?: number;
  // The nickname (or stream label) as seen: the Blocked page's row, and
  // for a person half of the match (seenNickname; a native Mumble user's
  // Mumble name).
  nickname: string;
  // When, in ms since the epoch.
  at: number;
}

export type BlockInput = Omit<BlockEntry, 'id' | 'at'>;

// The key a block is filed under: the relay's origin.
export function serverKey(serverUrl: string): string {
  try {
    return new URL(serverUrl).origin;
  } catch {
    return serverUrl.replace(/\/+$/, '');
  }
}

// The host a person reads, as the server picker shows it.
export function serverHost(serverUrl: string): string {
  try {
    return new URL(serverUrl).host;
  } catch {
    return serverUrl;
  }
}

function isEntry(v: unknown): v is BlockEntry {
  if (typeof v !== 'object' || v === null) return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.id === 'string' &&
    typeof e.server === 'string' &&
    (e.kind === 'stream' || e.kind === 'person') &&
    Array.isArray(e.broadcastIds) &&
    e.broadcastIds.every((b) => typeof b === 'string') &&
    (e.room === undefined || typeof e.room === 'string') &&
    (e.participantId === undefined || typeof e.participantId === 'number') &&
    (e.voiceSession === undefined || typeof e.voiceSession === 'number') &&
    typeof e.nickname === 'string' &&
    typeof e.at === 'number'
  );
}

// Unreadable storage, or a malformed list, reads as nobody blocked; one bad
// entry is dropped, not the list.
export function loadBlocks(): BlockEntry[] {
  const raw = readStored(BLOCKED_KEY);
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
  } catch {
    return [];
  }
}

// Set while the stored list is behind this page's (a write was refused:
// storage blocked or full). Then the page's list is the only whole copy, so
// writes start from it and a reload keeps it, until a write goes through.
let unsaved = false;

function saveBlocks(entries: BlockEntry[]): void {
  unsaved = !writeStored(BLOCKED_KEY, entries.length === 0 ? null : JSON.stringify(entries));
}

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}

// ---- Matching (D18) ---------------------------------------------------------

export function isStreamBlocked(entries: readonly BlockEntry[], server: string, broadcastId: string): boolean {
  return entries.some((e) => e.server === server && e.broadcastIds.includes(broadcastId));
}

// The nickname a person block records and matches: the room's, or 'Guest'
// for an empty one, as the sheet names them.
export function seenNickname(nickname: string): string {
  return nickname || 'Guest';
}

function personMatch(e: BlockEntry, server: string, room: string): boolean {
  return e.server === server && e.kind === 'person' && e.room === room;
}

// A gawk participant: their ID in this room and the nickname they show now.
function participantMatch(e: BlockEntry, participantId: number, nickname: string): boolean {
  return e.participantId === participantId && e.nickname === seenNickname(nickname);
}

// A native Mumble user: their session and Mumble name. A gawk participant's
// own voice session is theirs only through their ID.
function mumbleMatch(e: BlockEntry, session: number, name: string): boolean {
  return e.participantId === undefined && e.voiceSession === session && e.nickname === name;
}

export function isPersonBlocked(
  entries: readonly BlockEntry[],
  server: string,
  room: string,
  participantId: number,
  nickname: string,
): boolean {
  const r = room.toLowerCase();
  return entries.some((e) => personMatch(e, server, r) && participantMatch(e, participantId, nickname));
}

// A voice roster entry matching a blocked participant (nickname is theirs in
// the room) or a blocked native user in this room.
export function isVoiceBlocked(
  entries: readonly BlockEntry[],
  server: string,
  room: string,
  v: Pick<VoiceRosterEntry, 'session' | 'participantId' | 'name'>,
  nickname?: string,
): boolean {
  if (v.participantId !== 0) {
    return nickname !== undefined && isPersonBlocked(entries, server, room, v.participantId, nickname);
  }
  const r = room.toLowerCase();
  return entries.some((e) => personMatch(e, server, r) && mumbleMatch(e, v.session, v.name));
}

// A person block that saw one of these broadcast IDs: whoever owns one now
// is that person (OD15: a broadcaster who resumes keeps their ID), in any
// room on this server, as on iOS and Android.
export function ownedBlock(entries: readonly BlockEntry[], server: string, ownedIds: readonly string[]): BlockEntry | null {
  if (ownedIds.length === 0) return null;
  return entries.find((e) => e.server === server && e.kind === 'person' && e.broadcastIds.some((id) => ownedIds.includes(id))) ?? null;
}

// The entry an Unblock in a room acts on: the person's, by participant ID or
// voice session, with the name they show (as the match goes).
export function personEntry(
  entries: readonly BlockEntry[],
  server: string,
  room: string,
  who: { participantId?: number; voiceSession?: number; name: string },
): BlockEntry | null {
  const r = room.toLowerCase();
  return (
    entries.find(
      (e) =>
        personMatch(e, server, r) &&
        ((who.participantId !== undefined && participantMatch(e, who.participantId, who.name)) ||
          (who.participantId === undefined && who.voiceSession !== undefined && mumbleMatch(e, who.voiceSession, who.name))),
    ) ?? null
  );
}

// The person blocks a rename moves, as [id, new nickname]: a participant in
// room `room` whose nickname changed from prev to next. Only within one
// snapshot (the caller's to check): a new RoomState may give the ID to
// someone else, so a rename across one is not followed.
export function renamedBlocks(
  entries: readonly BlockEntry[],
  server: string,
  room: string,
  prev: readonly { id: number; nickname: string }[],
  next: readonly { id: number; nickname: string }[],
): [string, string][] {
  const out: [string, string][] = [];
  for (const p of next) {
    const was = prev.find((q) => q.id === p.id);
    if (!was || was.nickname === p.nickname) continue;
    const e = personEntry(entries, server, room, { participantId: p.id, name: seenNickname(was.nickname) });
    if (e) out.push([e.id, seenNickname(p.nickname)]);
  }
  return out;
}

// ---- The store --------------------------------------------------------------

interface BlockStore {
  entries: BlockEntry[];
  block: (input: BlockInput) => BlockEntry;
  unblock: (id: string) => void;
  // A blocked person renamed within the same room snapshot: the block
  // follows them (review of #1114).
  rename: (id: string, nickname: string) => void;
  // Unblocks every entry naming this broadcast ID on this server (the
  // standalone player's card).
  unblockStream: (server: string, broadcastId: string) => void;
  // Re-reads the list, as a new page load would.
  reload: () => void;
}

// Every write starts from what is stored, not this tab's copy: another tab
// may have blocked or unblocked since (review of #1114). Unless storage
// refused this page's last write: then from this page's copy.
function current(get: () => BlockStore): BlockEntry[] {
  return unsaved ? get().entries : loadBlocks();
}

export const useBlockStore = create<BlockStore>((set, get) => ({
  entries: loadBlocks(),
  block: (input) => {
    const entry: BlockEntry = {
      ...input,
      room: input.room?.toLowerCase(),
      broadcastIds: [...new Set(input.broadcastIds)],
      id: newId(),
      at: Date.now(),
    };
    if (entry.room === undefined) delete entry.room;
    const entries = [...current(get), entry];
    saveBlocks(entries);
    set({ entries });
    return entry;
  },
  unblock: (id) => {
    const entries = current(get).filter((e) => e.id !== id);
    saveBlocks(entries);
    set({ entries });
  },
  rename: (id, nickname) => {
    const entries = current(get).map((e) => (e.id === id ? { ...e, nickname } : e));
    saveBlocks(entries);
    set({ entries });
  },
  unblockStream: (server, broadcastId) => {
    const entries = current(get).filter((e) => !(e.server === server && e.broadcastIds.includes(broadcastId)));
    saveBlocks(entries);
    set({ entries });
  },
  reload: () => {
    // A list only this page holds is written first, if storage now takes it.
    if (unsaved) saveBlocks(get().entries);
    if (!unsaved) set({ entries: loadBlocks() });
  },
}));

// Another tab's change shows here at once (storage events fire only in the
// other tabs; null is a clear()).
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === BLOCKED_KEY || e.key === null) useBlockStore.getState().reload();
  });
}
