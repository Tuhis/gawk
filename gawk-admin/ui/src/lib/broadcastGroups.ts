import type { Broadcast, BroadcastRoom } from '../api/types.ts';

/** How the Broadcasts view lays its rows out (R103, docs/106 D9). */
export type BroadcastLayout = 'rooms' | 'list';

const LAYOUT_KEY = 'gawk-admin:broadcasts-layout';

/** By room unless this browser chose the list, or cannot say. */
export function loadLayout(): BroadcastLayout {
  try {
    return window.localStorage.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'rooms';
  } catch {
    return 'rooms';
  }
}

export function saveLayout(layout: BroadcastLayout) {
  try {
    window.localStorage.setItem(LAYOUT_KEY, layout);
  } catch {
    // Storage is blocked: the choice lasts as long as the page.
  }
}

export type BroadcastGroup =
  | { kind: 'unknown'; id: string; rows: Broadcast[] }
  | { kind: 'outside'; id: string; rows: Broadcast[] }
  | { kind: 'room'; id: string; room: BroadcastRoom; rows: Broadcast[] };

/**
 * The rows by room: the ones in no room first, then one group per room in the
 * server's order. A group without rows is left out.
 *
 * When the server could not tell every row's room, the ones without a room are
 * "unknown", never "outside": the difference is the point (docs/106 D4).
 */
export function groupByRoom(rows: Broadcast[], rooms: BroadcastRoom[], roomsKnown: boolean): BroadcastGroup[] {
  const listed = new Set(rooms.map((r) => r.name));
  const loose = rows.filter((b) => !b.room || !listed.has(b.room));
  const groups: BroadcastGroup[] = [
    { kind: roomsKnown ? 'outside' : 'unknown', id: '', rows: loose },
    ...rooms.map((room) => ({
      kind: 'room' as const,
      id: room.name,
      room,
      rows: rows.filter((b) => b.room === room.name),
    })),
  ];
  return groups.filter((g) => g.rows.length > 0);
}

export function roomName(room: BroadcastRoom): string {
  return room.displayName || room.code;
}

const NAMES_SHOWN = 8;

/** `3 people: Emma, Niko, Otso`, cut after eight names. */
export function describePeople(room: BroadcastRoom): string {
  const names = (room.participants ?? []).map((p) => p.nickname).sort((a, b) => a.localeCompare(b));
  if (names.length === 0) return 'nobody in the room';
  const more = names.length - NAMES_SHOWN;
  return `${names.length} ${names.length === 1 ? 'person' : 'people'}: ${names.slice(0, NAMES_SHOWN).join(', ')}${
    more > 0 ? ` and ${more} more` : ''
  }`;
}
