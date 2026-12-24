// R100 (docs/103 D17, D18, OD13–OD15, OD24): who this browser blocked. A
// local list per server in localStorage under `gawk:blocked`, never sent
// anywhere and never pruned. A block covers only the IDs that were seen
// (OD15): a person's broadcast IDs, their participant ID in that room, and
// their voice session. Someone who starts a new broadcast or rejoins under a
// new session isn't blocked.
//
// The web client sees no home epoch, so a person's entry keys their
// participant ID by the room's code alone.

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
  // The nickname (or stream label) as seen, for the Blocked page only.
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

function saveBlocks(entries: BlockEntry[]): void {
  writeStored(BLOCKED_KEY, entries.length === 0 ? null : JSON.stringify(entries));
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

export function isPersonBlocked(
  entries: readonly BlockEntry[],
  server: string,
  room: string,
  participantId: number,
): boolean {
  const r = room.toLowerCase();
  return entries.some(
    (e) => e.server === server && e.kind === 'person' && e.room === r && e.participantId === participantId,
  );
}

// A voice roster entry matching a blocked participant or a blocked voice
// session in this room.
export function isVoiceBlocked(
  entries: readonly BlockEntry[],
  server: string,
  room: string,
  v: Pick<VoiceRosterEntry, 'session' | 'participantId'>,
): boolean {
  if (v.participantId !== 0 && isPersonBlocked(entries, server, room, v.participantId)) return true;
  const r = room.toLowerCase();
  return entries.some(
    (e) => e.server === server && e.kind === 'person' && e.room === r && e.voiceSession === v.session,
  );
}

// The entry an Unblock in a room acts on: the person's, by participant ID or
// voice session.
export function personEntry(
  entries: readonly BlockEntry[],
  server: string,
  room: string,
  who: { participantId?: number; voiceSession?: number },
): BlockEntry | null {
  const r = room.toLowerCase();
  return (
    entries.find(
      (e) =>
        e.server === server &&
        e.kind === 'person' &&
        e.room === r &&
        ((who.participantId !== undefined && e.participantId === who.participantId) ||
          (who.voiceSession !== undefined && e.voiceSession === who.voiceSession)),
    ) ?? null
  );
}

// ---- The store --------------------------------------------------------------

interface BlockStore {
  entries: BlockEntry[];
  block: (input: BlockInput) => BlockEntry;
  unblock: (id: string) => void;
  // Unblocks every entry naming this broadcast ID on this server (the
  // standalone player's card).
  unblockStream: (server: string, broadcastId: string) => void;
  // Re-reads the list, as a new page load would.
  reload: () => void;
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
    const entries = [...get().entries, entry];
    saveBlocks(entries);
    set({ entries });
    return entry;
  },
  unblock: (id) => {
    const entries = get().entries.filter((e) => e.id !== id);
    saveBlocks(entries);
    set({ entries });
  },
  unblockStream: (server, broadcastId) => {
    const entries = get().entries.filter((e) => !(e.server === server && e.broadcastIds.includes(broadcastId)));
    saveBlocks(entries);
    set({ entries });
  },
  reload: () => set({ entries: loadBlocks() }),
}));
