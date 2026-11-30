// What a device remembers about faces in the room view (R89, docs/93 §5.5,
// §5.6): whether the streamers' faces are docked to the side in Grid and Fit
// (OD4), which edge Focus keeps its faces on (the drag), and whose camera is
// hidden "for you" in each room. The first two are per device; the last is
// per room, like What to show (roomPrefs.ts' picks), and keyed by the room
// code in lower case as those are.

import { readStored, writeStored } from '../../../lib/storage';

const DOCK_KEY = 'gawk:room-faces-docked';
const SIDE_KEY = 'gawk:room-faces-side';
const HIDDEN_KEY = 'gawk:room-hidden-cameras';

// As many rooms as What to show remembers (roomPrefs.ts).
export const MAX_HIDDEN_CAMERA_ROOMS = 20;
export const MAX_HIDDEN_CAMERAS_PER_ROOM = 64;

// Grid and Fit: the streamers' faces sit in the left column instead of on
// their streams. One setting for all of them.
export function loadFacesDocked(): boolean {
  return readStored(DOCK_KEY) === '1';
}

export function saveFacesDocked(docked: boolean): void {
  writeStored(DOCK_KEY, docked ? '1' : null);
}

// Focus: the edge the face column floats on. The thumbnails take the other.
export type FacesSide = 'left' | 'right';

export function loadFacesSide(): FacesSide {
  return readStored(SIDE_KEY) === 'right' ? 'right' : 'left';
}

export function saveFacesSide(side: FacesSide): void {
  writeStored(SIDE_KEY, side === 'right' ? 'right' : null);
}

interface StoredHidden {
  code: string;
  names: string[];
}

// The stored list, most recently changed last (an array for the reason
// roomPrefs.ts gives). Anything malformed reads as nothing remembered.
function readHidden(): StoredHidden[] {
  const raw = readStored(HIDDEN_KEY);
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: StoredHidden[] = [];
  for (const e of parsed as unknown[]) {
    if (typeof e !== 'object' || e === null) continue;
    const { code, names } = e as Record<string, unknown>;
    if (typeof code !== 'string' || code === '' || !Array.isArray(names)) continue;
    out.push({
      code,
      names: names.filter((n): n is string => typeof n === 'string' && n !== '').slice(-MAX_HIDDEN_CAMERAS_PER_ROOM),
    });
  }
  return out;
}

// Whose camera this device hides in a room, by nickname: a participant ID is
// new on every (re)connect, a nickname is what the person keeps.
export function loadHiddenCameras(code: string): string[] {
  if (code === '') return [];
  return readHidden().find((h) => h.code === code)?.names ?? [];
}

// Moves the room to the end of the list and drops the least recently used
// past the cap; a room with nobody hidden is forgotten.
export function saveHiddenCameras(code: string, names: readonly string[]): void {
  if (code === '') return;
  const list = readHidden().filter((h) => h.code !== code);
  if (names.length > 0) list.push({ code, names: names.slice(-MAX_HIDDEN_CAMERAS_PER_ROOM) });
  const kept = list.slice(-MAX_HIDDEN_CAMERA_ROOMS);
  writeStored(HIDDEN_KEY, kept.length > 0 ? JSON.stringify(kept) : null);
}

// ---- Dragged faces (CM10, D28, D29) ----------------------------------------

// Focus: where each face that was dragged out of the column sits. Grid and
// Fit: where each streamer's face sits on their own tile. Per room, by
// nickname for the reason hidden cameras are, as a spot (faceSpots.ts).
// Focus's list is in the order the faces were placed, the latest last: the
// resolver lets earlier ones keep their place.
export type SpotKind = 'focus' | 'tile';

const SPOT_KEYS: Record<SpotKind, string> = {
  focus: 'gawk:room-face-spots',
  tile: 'gawk:room-tile-face-spots',
};

export interface NamedSpot {
  name: string;
  x: number;
  y: number;
}

interface StoredSpots {
  code: string;
  spots: NamedSpot[];
}

const unit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

function readSpots(kind: SpotKind): StoredSpots[] {
  const raw = readStored(SPOT_KEYS[kind]);
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: StoredSpots[] = [];
  for (const e of parsed as unknown[]) {
    if (typeof e !== 'object' || e === null) continue;
    const { code, spots } = e as Record<string, unknown>;
    if (typeof code !== 'string' || code === '' || !Array.isArray(spots)) continue;
    const seen = new Set<string>();
    const clean: NamedSpot[] = [];
    for (const s of spots as unknown[]) {
      if (typeof s !== 'object' || s === null) continue;
      const { name, x, y } = s as Record<string, unknown>;
      if (typeof name !== 'string' || name === '' || seen.has(name) || !unit(x) || !unit(y)) continue;
      seen.add(name);
      clean.push({ name, x, y });
    }
    out.push({ code, spots: clean.slice(-MAX_HIDDEN_CAMERAS_PER_ROOM) });
  }
  return out;
}

export function loadFaceSpots(kind: SpotKind, code: string): NamedSpot[] {
  if (code === '') return [];
  return readSpots(kind).find((s) => s.code === code)?.spots ?? [];
}

// As saveHiddenCameras: the room moves to the end, the least recently used
// past the cap is dropped, and a room with no spot left is forgotten.
export function saveFaceSpots(kind: SpotKind, code: string, spots: readonly NamedSpot[]): void {
  if (code === '') return;
  const list = readSpots(kind).filter((s) => s.code !== code);
  if (spots.length > 0) list.push({ code, spots: spots.slice(-MAX_HIDDEN_CAMERAS_PER_ROOM) });
  const kept = list.slice(-MAX_HIDDEN_CAMERA_ROOMS);
  writeStored(SPOT_KEYS[kind], kept.length > 0 ? JSON.stringify(kept) : null);
}

// A face put at a spot: moved to the end (it was placed last), or removed
// with null.
export function withSpot(spots: readonly NamedSpot[], name: string, spot: { x: number; y: number } | null): NamedSpot[] {
  const rest = spots.filter((s) => s.name !== name);
  return spot ? [...rest, { name, x: spot.x, y: spot.y }] : rest;
}
