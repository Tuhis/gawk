// The call's layout model (R89, docs/93 §5.5, D13–D16): who has a face on the
// stage, and where each face goes for what is in the room and the layout
// segment. Pure, like fitLayout.ts: the room view feeds it the rosters and
// renders what comes back, so every row of §5.5's table has a unit test.
//
// One rule runs through all of it (D15): a face appears once. A streamer's
// face rides on their own stream; everyone else on the stage is in the left
// column.

import {
  ROOM_VOICE_KIND_GAWK,
  type RoomCamera,
  type RoomParticipant,
  type RoomStreamOwner,
  type VoiceRosterEntry,
} from '../../../transport/wire';
import { mergeVoiceRoster, type VoiceRosterRow } from '../voice/voiceRoster';

// ---- Sizes (docs/93 §5.5). One definition: the components hand these to the
// stylesheet as custom properties, so no number is repeated in CSS. ----------

// A bubble in the left column, and the current speaker's in Focus (D16).
export const BUBBLE_PX = 84;
export const SPEAKER_BUBBLE_PX = 136;
// A streamer's face on their own tile (Grid, Fit) and on their thumbnail's
// corner (Focus).
export const TILE_FACE_PX = 72;
export const THUMB_FACE_PX = 52;
// The gutter Grid and Fit reserve so no face covers a stream.
export const GUTTER_PX = 170;
// A Focus thumbnail.
export const THUMB_WIDTH_PX = 216;
export const THUMB_HEIGHT_PX = 122;
// Between two bubbles of a column (the name chip hangs below each).
export const COLUMN_GAP_PX = 22;
// The header and footer bands a column stays clear of.
export const COLUMN_TOP_PX = 72;
export const COLUMN_BOTTOM_PX = 96;

// The call bar's controls are thumb-sized, as the phone's thumb bar is
// (docs/82).
export const TOUCH_TARGET_PX = 44;

// ---- Who is on the stage (D14) ---------------------------------------------

export interface StagePerson {
  // Stable for the person while they stay: 'p<participant ID>' for a gawk
  // participant, 'm<Mumble session>' for a native Mumble user.
  key: string;
  // Null for a native Mumble user, who is in no gawk roster.
  participantId: number | null;
  name: string;
  you: boolean;
  // A native Mumble user: never a camera, and the existing Mumble tag.
  mumble: boolean;
  // Their camera is on (the camera roster names them).
  camera: boolean;
  // Their row in the voice roster, or null when they are not in voice.
  voice: VoiceRosterRow | null;
  // The room's streams they attached (D4), in room order.
  streamIds: string[];
}

export interface StageInput {
  participants: readonly RoomParticipant[];
  yourId: number;
  voice: readonly VoiceRosterEntry[] | null;
  // This browser's own Mumble session, once it is in voice.
  ownSession: number | null;
  cameras: readonly RoomCamera[] | null;
  owners: readonly RoomStreamOwner[];
  // Every stream in the room, in room order.
  attachmentIds: readonly string[];
}

// What stands in for a face that is not live video.
export function initialOf(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? '?';
}

// Everyone in voice and everyone with a camera on. People who are only
// watching stay in the People panel. Room order, then the native Mumble
// users in the voice roster's order, so nobody moves as people talk.
export function stagePeople(input: StageInput): StagePerson[] {
  const entries = input.voice ?? [];
  const rows = mergeVoiceRoster(entries, input.participants, input.yourId, input.ownSession);
  const voiceOf = new Map<number, VoiceRosterRow>();
  const native: { entry: VoiceRosterEntry; row: VoiceRosterRow }[] = [];
  const known = new Set(input.participants.map((p) => p.id));
  entries.forEach((entry, i) => {
    const row = rows[i];
    if (entry.kind === ROOM_VOICE_KIND_GAWK && known.has(entry.participantId)) {
      if (!voiceOf.has(entry.participantId)) voiceOf.set(entry.participantId, row);
    } else {
      // A native Mumble user, or a bridged one whose participant the room
      // roster does not (yet) list: shown under the voice roster's name.
      native.push({ entry, row });
    }
  });
  const cameraIds = new Set((input.cameras ?? []).map((c) => c.participantId));
  const inRoom = new Set(input.attachmentIds);
  const streamsOf = (id: number) =>
    input.attachmentIds.filter((b) => input.owners.some((o) => o.broadcastId === b && o.participantId === id && inRoom.has(b)));

  const people: StagePerson[] = [];
  for (const p of input.participants) {
    const voice = voiceOf.get(p.id) ?? null;
    const camera = cameraIds.has(p.id);
    if (voice === null && !camera) continue;
    people.push({
      key: `p${p.id}`,
      participantId: p.id,
      name: p.nickname || voice?.label || 'Guest',
      you: p.id === input.yourId,
      mumble: false,
      camera,
      voice,
      streamIds: streamsOf(p.id),
    });
  }
  for (const { entry, row } of native) {
    people.push({
      key: `m${entry.session}`,
      participantId: null,
      name: row.label,
      you: row.you,
      mumble: row.mumble,
      camera: false,
      voice: row,
      streamIds: [],
    });
  }
  return people;
}

// ---- Where each face goes (§5.5's table) -----------------------------------

// What is on the stage:
//   'tiles' — nobody streams: people fill it as tiles (canvas C3);
//   'focus' — streams, Focus: one stream full-bleed (C, C2);
//   'all'   — streams, Grid or Fit (C4);
//   'aside' — the room has streams but none is shown (What to show → None, or
//             every stream unticked): people wait in the column as bubbles.
export type StageLayout = 'tiles' | 'focus' | 'all' | 'aside';

export interface PlaceOptions {
  layout: StageLayout;
  // The streams on the stage, in room order.
  shownIds: readonly string[];
  // Focus: the stream that fills the window.
  focusedId: string | null;
  // Grid and Fit: the streamers' faces are docked to the side (OD4).
  docked: boolean;
}

export interface ColumnFace {
  person: StagePerson;
  // A streamer standing in the column instead of on their stream: the
  // focused stream's owner, or a docked face. Drawn with a screen icon.
  screen: boolean;
}

export interface FacePlacement {
  // The left column (or, with no stream, the tiles), top to bottom.
  column: ColumnFace[];
  // The face riding each shown stream, by broadcast ID.
  onStream: Map<string, StagePerson>;
}

export function placeFaces(people: readonly StagePerson[], opts: PlaceOptions): FacePlacement {
  const onStream = new Map<string, StagePerson>();
  const column: ColumnFace[] = [];
  const shown = new Set(opts.shownIds);
  const streamsOnStage = opts.layout === 'focus' || opts.layout === 'all';
  for (const person of people) {
    // The stream this person's face belongs to: one of theirs that is on the
    // stage. The focused one first, so a streamer with two streams is drawn
    // where the eye is.
    const mine = streamsOnStage ? person.streamIds.filter((id) => shown.has(id)) : [];
    if (mine.length === 0) {
      // Not streaming (as far as this stage shows): the left column, always.
      // With no stream on the stage, that is everyone, streamers included.
      column.push({ person, screen: false });
      continue;
    }
    // A streamer with no camera has no bubble on their stream, nor one
    // standing in for it: their name chip is enough.
    if (!person.camera) continue;
    const focusedMine = opts.layout === 'focus' && opts.focusedId !== null && mine.includes(opts.focusedId);
    if (focusedMine || (opts.layout === 'all' && opts.docked)) {
      column.push({ person, screen: true });
    } else {
      onStream.set(mine[0], person);
    }
  }
  return { column, onStream };
}

// Which layout the stage is in. `attachments` is every stream in the room,
// `shown` the ones on the stage, `mode` the layout segment as it applies.
export function stageLayoutOf(attachments: number, shown: number, mode: 'grid' | 'fit' | 'focus'): StageLayout {
  if (attachments === 0) return 'tiles';
  if (shown === 0) return 'aside';
  return mode === 'focus' ? 'focus' : 'all';
}

// ---- A face's menu (§5.6) ---------------------------------------------------

// What the menu of one face holds.
export interface FaceMenuParts {
  // Per-person volume: only for someone else in voice, while this browser is
  // connected to it (the voice roster row's rule).
  volume: boolean;
  // "Hide camera for you": whether it is hidden now, or null when the person
  // has no camera to hide (or is you).
  cameraHidden: boolean | null;
  // Grid and Fit: whether the streamers' faces are docked; null elsewhere.
  docked: boolean | null;
}

// A face with nothing to offer has no menu and is not a control.
export function faceMenuHasParts(parts: FaceMenuParts): boolean {
  return parts.volume || parts.cameraHidden !== null || parts.docked !== null;
}

// ---- Overflow ---------------------------------------------------------------

// How many bubbles a column of the given height holds. `enlarge`: Focus,
// where one bubble may be the speaker's larger one. Unknown height (0, as in
// jsdom) holds everyone.
export function columnCapacity(heightPx: number, enlarge: boolean): number {
  if (!(heightPx > 0)) return Number.POSITIVE_INFINITY;
  const room = heightPx - COLUMN_TOP_PX - COLUMN_BOTTOM_PX - (enlarge ? SPEAKER_BUBBLE_PX - BUBBLE_PX : 0);
  return Math.max(1, Math.floor((room + COLUMN_GAP_PX) / (BUBBLE_PX + COLUMN_GAP_PX)));
}

export interface Overflow<T> {
  visible: T[];
  // Collapsed into the "+N" bubble, which opens the People panel.
  hidden: T[];
}

// Exactly `places` of the faces (all of them when they fit). Speakers are
// promoted into the visible set: one who would be hidden takes the place of
// the last visible person who is not speaking. The visible ones keep their
// order, so nobody else moves.
function pickVisible<T>(faces: readonly T[], places: number, speaking: (face: T) => boolean): Overflow<T> {
  if (faces.length <= places) return { visible: [...faces], hidden: [] };
  const chosen = new Set<number>();
  for (let i = 0; i < places; i++) chosen.add(i);
  for (let i = Math.max(0, places); i < faces.length; i++) {
    if (!speaking(faces[i])) continue;
    let out = -1;
    for (const j of chosen) if (!speaking(faces[j]) && j > out) out = j;
    if (out === -1) break;
    chosen.delete(out);
    chosen.add(i);
  }
  const visible: T[] = [];
  const hidden: T[] = [];
  faces.forEach((f, i) => (chosen.has(i) ? visible : hidden).push(f));
  return { visible, hidden };
}

// At most `capacity` places, the last of them the "+N" bubble when not
// everyone fits.
export function splitOverflow<T>(faces: readonly T[], capacity: number, speaking: (face: T) => boolean): Overflow<T> {
  if (faces.length <= capacity) return { visible: [...faces], hidden: [] };
  return pickVisible(faces, Math.max(0, Math.floor(capacity) - 1), speaking);
}

// The current speaker of a column: the first one speaking, in column order.
export function currentSpeaker<T>(faces: readonly T[], speaking: (face: T) => boolean): T | null {
  return faces.find(speaking) ?? null;
}
