// The per-browser room preferences:
//
//   gawk:nickname                 the participant's remembered nickname
//   gawk:room-mode                grid | fit | focus — the layout mode (a
//                                 stored `hidden`, from before R86, loads as
//                                 None: docs/90 D6)
//   gawk:room-grid                grid | fit — the last all-POV mode chosen,
//                                 where `0` returns to (R83, docs/87 D2)
//   gawk:room-videos              `off` while None is on, in every room (the
//                                 old Hide videos; docs/90 D5)
//   gawk:room-picks               per room code, whether Choose is on and
//                                 the broadcast IDs hidden there (docs/90 D5)
//   gawk:room-preset              the playback preset the focused / grid
//                                 tiles use (small tiles drop its pacing)
//   gawk:room-volume:<broadcast>  a tile's own level, 0..1
//   gawk:room-master-volume       the footer's master level, 0..1, in every
//                                 room
//   gawk:room-master-muted        `1` while Mute all is on, in every room

import { readStored, writeStored } from '../../lib/storage';
import { MAX_ROOM_NICKNAME_LEN } from '../../transport/wire';
import { DEFAULT_PRESET, PRESETS, type PresetId } from '../viewer/playbackPresets';

export type RoomMode = 'grid' | 'fit' | 'focus';
// The modes that show every POV at once.
export type RoomAllMode = 'grid' | 'fit';

// R86 (docs/90): which streams are on the stage. 'some' is Choose: every
// stream but the hidden ones.
export type RoomVisibility = 'all' | 'some' | 'none';

// A room's Choose state. `hidden` is kept while All streams is on, so going
// back to Choose restores it (D5).
export interface RoomPicks {
  choose: boolean;
  hidden: string[];
}

// Frozen: it is every unknown room's answer, so nothing may change it in place.
export const NO_PICKS: RoomPicks = Object.freeze({ choose: false, hidden: Object.freeze([]) as unknown as string[] });

const NICKNAME_KEY = 'gawk:nickname';
const MODE_KEY = 'gawk:room-mode';
const GRID_KEY = 'gawk:room-grid';
const PRESET_KEY = 'gawk:room-preset';
const VIDEOS_KEY = 'gawk:room-videos';
const PICKS_KEY = 'gawk:room-picks';
// D5: the rooms remembered, most recently used last, and the hidden IDs kept
// per room.
export const MAX_PICK_ROOMS = 20;
export const MAX_HIDDEN_PER_ROOM = 64;
const VOLUME_PREFIX = 'gawk:room-volume:';
const MASTER_VOLUME_KEY = 'gawk:room-master-volume';
const MASTER_MUTED_KEY = 'gawk:room-master-muted';

// Collapse whitespace and bound to `maxBytes` of UTF-8, the unit the wire
// limits are in. Cuts whole characters: half a surrogate pair is not valid
// UTF-8, and the room encoder refuses it.
export function sanitizeRoomText(raw: string, maxBytes: number): string {
  const chars = Array.from(raw.trim().replace(/\s+/g, ' '));
  const encoder = new TextEncoder();
  while (chars.length > 0 && encoder.encode(chars.join('')).length > maxBytes) chars.pop();
  return chars.join('').trim();
}

export function sanitizeNickname(raw: string): string {
  return sanitizeRoomText(raw, MAX_ROOM_NICKNAME_LEN);
}

export function loadNickname(): string | null {
  const v = readStored(NICKNAME_KEY);
  if (v === null) return null;
  const clean = sanitizeNickname(v);
  return clean === '' ? null : clean;
}

export function saveNickname(nickname: string): void {
  const clean = sanitizeNickname(nickname);
  writeStored(NICKNAME_KEY, clean === '' ? null : clean);
}

// D6: before R86 Hide videos was a fourth layout mode. A stored one becomes
// None, with the layout `0` would have returned to. Runs before every read
// of either key, and once it has rewritten the mode it never runs again. The
// mode is rewritten only once None reads back: a failed write (a full
// storage quota) must not lose the old answer, so until it succeeds the
// stored `hidden` itself still reads as None.
function migrateHiddenMode(): void {
  if (readStored(MODE_KEY) !== 'hidden') return;
  writeStored(VIDEOS_KEY, 'off');
  if (readStored(VIDEOS_KEY) === 'off') writeStored(MODE_KEY, loadRoomAllMode());
}

// `fallback` is the layout with nothing saved: Fit on a portrait phone
// (mobile review F5), Grid elsewhere.
export function loadRoomMode(fallback: RoomMode = 'grid'): RoomMode {
  migrateHiddenMode();
  const v = readStored(MODE_KEY);
  if (v === 'hidden') return loadRoomAllMode();
  if (v === 'grid' || v === 'fit' || v === 'focus') return v;
  return fallback;
}

export function saveRoomMode(mode: RoomMode): void {
  writeStored(MODE_KEY, mode);
}

// `fallback` with nothing saved: Fit on a portrait phone (mobile review F5).
export function loadRoomAllMode(fallback: RoomAllMode = 'grid'): RoomAllMode {
  const v = readStored(GRID_KEY);
  if (v === 'fit' || v === 'grid') return v;
  return fallback;
}

export function saveRoomAllMode(mode: RoomAllMode): void {
  writeStored(GRID_KEY, mode);
}

// R91 (docs/95 D8): in a room with cameras the stage arranges itself, and
// the one thing left to choose, with two or more screens on it, is whether
// they are all shown side by side or one of them is big. A room with
// cameras neither reads nor writes the layout keys above.
export type CallScreens = 'all' | 'one';
const CALL_SCREENS_KEY = 'gawk:call-screens';

export function loadCallScreens(): CallScreens {
  return readStored(CALL_SCREENS_KEY) === 'one' ? 'one' : 'all';
}

export function saveCallScreens(choice: CallScreens): void {
  writeStored(CALL_SCREENS_KEY, choice);
}

// None: no stream on the stage, in any room.
export function loadVideosOff(): boolean {
  migrateHiddenMode();
  return readStored(VIDEOS_KEY) === 'off' || readStored(MODE_KEY) === 'hidden';
}

export function saveVideosOff(off: boolean): void {
  writeStored(VIDEOS_KEY, off ? 'off' : null);
  // An unmigrated `hidden` would read as None again (see the migration).
  if (!off && readStored(MODE_KEY) === 'hidden') writeStored(MODE_KEY, loadRoomAllMode());
}

interface StoredPicks {
  code: string;
  choose: boolean;
  hidden: string[];
}

// The stored list, most recently changed last. An array, not an object keyed
// by code: an all-digit code would be an integer key, which objects order
// first whatever its age. Anything malformed reads as nothing remembered.
function readPicks(): StoredPicks[] {
  const raw = readStored(PICKS_KEY);
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: StoredPicks[] = [];
  for (const e of parsed as unknown[]) {
    if (typeof e !== 'object' || e === null) continue;
    const { code, choose, hidden } = e as Record<string, unknown>;
    if (typeof code !== 'string' || code === '') continue;
    out.push({
      code,
      choose: choose === true,
      hidden: Array.isArray(hidden)
        ? hidden.filter((id): id is string => typeof id === 'string').slice(-MAX_HIDDEN_PER_ROOM)
        : [],
    });
  }
  return out;
}

export function loadRoomPicks(code: string): RoomPicks {
  if (code === '') return NO_PICKS;
  const e = readPicks().find((p) => p.code === code);
  return e ? { choose: e.choose, hidden: e.hidden } : NO_PICKS;
}

// Moves the room to the end of the list, then drops the least recently used
// past the cap. A room back to All streams with nothing hidden is forgotten.
// The room view saves on every change and on entering a room.
export function saveRoomPicks(code: string, picks: RoomPicks): void {
  if (code === '') return;
  const list = readPicks().filter((p) => p.code !== code);
  if (picks.choose || picks.hidden.length > 0) {
    list.push({ code, choose: picks.choose, hidden: picks.hidden.slice(-MAX_HIDDEN_PER_ROOM) });
  }
  const kept = list.slice(-MAX_PICK_ROOMS);
  writeStored(PICKS_KEY, kept.length > 0 ? JSON.stringify(kept) : null);
}

export function loadRoomPreset(): PresetId {
  const v = readStored(PRESET_KEY);
  return PRESETS.some((p) => p.id === v) ? (v as PresetId) : DEFAULT_PRESET;
}

export function saveRoomPreset(id: PresetId): void {
  writeStored(PRESET_KEY, id);
}

// A level, 0..1; full when unset or malformed.
function loadLevel(key: string): number {
  const raw = readStored(key);
  if (raw === null) return 1;
  const v = Number(raw);
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
}

function saveLevel(key: string, volume: number): void {
  writeStored(key, String(Math.max(0, Math.min(1, volume))));
}

export function loadTileVolume(broadcastId: string): number {
  return loadLevel(VOLUME_PREFIX + broadcastId);
}

export function saveTileVolume(broadcastId: string, volume: number): void {
  saveLevel(VOLUME_PREFIX + broadcastId, volume);
}

export function loadRoomMasterVolume(): number {
  return loadLevel(MASTER_VOLUME_KEY);
}

export function saveRoomMasterVolume(volume: number): void {
  saveLevel(MASTER_VOLUME_KEY, volume);
}

export function loadRoomMasterMuted(): boolean {
  return readStored(MASTER_MUTED_KEY) === '1';
}

export function saveRoomMasterMuted(muted: boolean): void {
  writeStored(MASTER_MUTED_KEY, muted ? '1' : null);
}
