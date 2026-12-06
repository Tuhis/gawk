// The call's layout model (R89, docs/93 §5.5, D13–D16): who has a face on the
// stage, and where each face goes for what is in the room and the layout
// segment. Pure, like fitLayout.ts: the room view feeds it the rosters and
// renders what comes back, so every row of §5.5's table has a unit test.
//
// One rule runs through all of it (D15): a face appears once. A streamer's
// face rides on their own stream; everyone else on the stage is in the left
// column.
//
// R91 (docs/95 D9) took two things out of it. You are never placed: not in
// the tiles, not in the column, not on your own stream's tile. You are the
// one circle in the bottom-right corner (SelfFace.tsx). And no face is drawn
// larger for speaking: every bubble of a layout is one size, so nothing
// moves when the speaker changes.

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

// A bubble in the left column. The speaker's is the same size (docs/95 D9).
export const BUBBLE_PX = 84;
// A streamer's face on their own tile (Grid, Fit) and on their thumbnail's
// corner (Focus). On a tile it grows with the tile (D27): a share of the
// tile's shorter side, never under the first number nor over the second.
export const TILE_FACE_PX = 72;
export const TILE_FACE_MAX_PX = 144;
export const TILE_FACE_SHARE = 0.2;
export const THUMB_FACE_PX = 52;
// Focus's bubbles grow a little with the stage's height (D27), from the
// size above up to this.
export const BUBBLE_MAX_PX = 112;
export const BUBBLE_SHARE = 0.09;
// The band a column of bubbles stands in the middle of where it floats over
// no stream (the room has streams, none is shown). It was the gutter beside
// several screens until R91 CL13: Fit has the whole stage there now, and the
// faces stand where the screens leave room (screenFaces.ts).
export const GUTTER_PX = 170;
// A Focus thumbnail.
export const THUMB_WIDTH_PX = 216;
export const THUMB_HEIGHT_PX = 122;
// Between two bubbles of a column (the name chip hangs below each).
export const COLUMN_GAP_PX = 22;
// The header and footer bands a column stays clear of.
export const COLUMN_TOP_PX = 72;
export const COLUMN_BOTTOM_PX = 96;

// Your own circle (docs/95 D9): this far off the stage's right edge, and its
// name chip this far above the bottom band (the footer, or the lifted bar).
export const SELF_SIDE_PX = 16;
export const SELF_CHIP_CLEAR_PX = 12;

// Your own circle's size: the column's bubble, a phone's own smaller one.
// Never larger, whoever speaks.
export function selfFaceSize(phone: boolean): number {
  return phone ? PHONE_BUBBLE_PX : BUBBLE_PX;
}

// What a face on a tile measures, as CSS for the tile's own size (the tile is
// a size container): the stylesheet resolves it, the drag measures it.
export function tileFaceCss(): string {
  return `clamp(${TILE_FACE_PX}px, ${TILE_FACE_SHARE * 100}cqmin, ${TILE_FACE_MAX_PX}px)`;
}

// The same rule in px, for a tile of that size.
export function tileFacePx(widthPx: number, heightPx: number): number {
  return clampPx(Math.min(widthPx, heightPx) * TILE_FACE_SHARE, TILE_FACE_PX, TILE_FACE_MAX_PX);
}

// A Focus bubble's size for a stage of that height: one size, whoever speaks
// (docs/95 D9). Unknown height (0) gets the smallest.
export function focusBubbleSize(heightPx: number): number {
  const h = heightPx > 0 ? heightPx : 0;
  return clampPx(h * BUBBLE_SHARE, BUBBLE_PX, BUBBLE_MAX_PX);
}

function clampPx(v: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, v)));
}

// ---- Phones (CM6, OD12, OD23) ----------------------------------------------

// How many camera pictures a phone plays at once: the speaker first, the rest
// initials behind "+N". No measurement has set this yet: it is the number
// CM0's phone rows (docs/93 §9.1) are to confirm or change, and this constant
// is the only place it lives. It applies at phone width only.
export const PHONE_VISIBLE_FACES = 4;
// The phone's people page: tiles in two columns, and the stream page's one
// floating bubble and its thumbnails' corner faces (canvas board P3).
export const PHONE_TILE_HEIGHT_PX = 132;
export const PHONE_TILE_GAP_PX = 8;
export const PHONE_TILE_COLUMNS = 2;
export const PHONE_BUBBLE_PX = 60;
export const PHONE_THUMB_FACE_PX = 34;
// The thumb bar's target size (docs/82): every control of the phone's call
// bar and its page indicator is at least this in both directions.
export const TOUCH_TARGET_PX = 44;
// The call bar's own box, and the most controls the phone's bar holds on
// every phone: the microphone (or Hold to talk), Camera and its caret, Share
// screen, Deafen, Leave (docs/95 D10). That many thumb-sized targets have to
// fit the narrowest phone the app supports. Switch camera is a seventh, in
// the bar only where the window has the width for it (phoneBarFits); it is
// in the Camera popover on every phone.
export const BAR_GAP_PX = 4;
export const BAR_PADDING_PX = 5;
export const BAR_MARGIN_PX = 12;
export const PHONE_BAR_MAX_CONTROLS = 6;
export const NARROWEST_PHONE_PX = 320;

// The call bar is centred in the footer where the footer is at least this
// wide: below it the footer's own controls (What to show, the quality, the
// volume, the stats) leave it no room, and it sits on the band above them.
// The room view measures the stage once and tells both the bar and the
// stage, so what must clear the bar clears it where it is.
//
// Measured in a browser (R91, 2026-12-06) with the bar at its widest, push
// to talk: 526 px since Leave and the Share arrow joined it (docs/95 D10),
// between a left group that ends 223 px in and a right group 294 px wide.
// docs/93's 1100 was for a bar without them.
export const CALL_BAR_FOOTER_MIN_PX = 1140;
// …and this wide where the footer also holds the two-way screens switch
// (docs/95 D8: two or more screens on the stage), which makes the left
// group end 418 px in, as the layout segment did.
export const CALL_BAR_FOOTER_SWITCH_MIN_PX = 1400;

// A lifted bar stands this far off the bottom (the stylesheet's
// .barBand[data-lifted]) and is this tall: its controls, its padding and its
// border. Tile chrome on the stage's bottom edge steps clear of both.
export const CALL_BAR_LIFT_REM = 4.75;
export const CALL_BAR_HEIGHT_PX = TOUCH_TARGET_PX + 2 * BAR_PADDING_PX + 2;
// The bottom chrome band with the bar lifted, in rem and px: the bar's top
// edge and a little air. Without the bar it is the footer's 4rem.
export const LIFTED_CHROME_BOTTOM = { rem: CALL_BAR_LIFT_REM + 0.25, px: CALL_BAR_HEIGHT_PX };

// False until the stage has been measured.
export function callBarLifted(footerWidthPx: number, withSwitch = false): boolean {
  return footerWidthPx > 0 && footerWidthPx < (withSwitch ? CALL_BAR_FOOTER_SWITCH_MIN_PX : CALL_BAR_FOOTER_MIN_PX);
}

// How wide the phone's bar is with that many controls, its border included.
export function phoneBarWidthPx(controls: number): number {
  return controls * TOUCH_TARGET_PX + Math.max(0, controls - 1) * BAR_GAP_PX + 2 * BAR_PADDING_PX + 2;
}

// Whether a window that wide holds a phone's bar of that many controls with
// its margins. Unknown width (0, as in jsdom) holds it.
export function phoneBarFits(controls: number, windowWidthPx: number): boolean {
  return !(windowWidthPx > 0) || phoneBarWidthPx(controls) + 2 * BAR_MARGIN_PX <= windowWidthPx;
}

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
  // The participants in voice listen-only (docs/95 OD15), by ID.
  listening?: readonly number[];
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
  const rows = mergeVoiceRoster(entries, input.participants, input.yourId, input.ownSession, input.listening);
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
//   'all'   — streams, all of them (C4; docs/95 D8, OD17): the people who are
//             not sharing are bubbles where the screens leave room
//             (screenFaces.ts);
//   'aside' — the room has streams but none is shown (What to show → None, or
//             every stream unticked): people wait in the column as bubbles.
export type StageLayout = 'tiles' | 'focus' | 'all' | 'aside';

export interface PlaceOptions {
  layout: StageLayout;
  // The streams on the stage, in room order.
  shownIds: readonly string[];
  // Focus: the stream that fills the window.
  focusedId: string | null;
  // All screens: the streamers' faces are docked (OD4): off their screens,
  // with the other bubbles.
  docked: boolean;
}

export interface ColumnFace {
  person: StagePerson;
  // A streamer standing in the column instead of on their stream: a docked
  // face. Drawn with a screen icon.
  screen: boolean;
}

export interface FacePlacement {
  // The left column (or, with no stream, the tiles), in order. Never you
  // (docs/95 D9).
  column: ColumnFace[];
  // The face riding each shown stream, by broadcast ID. Never yours.
  onStream: Map<string, StagePerson>;
}

export function placeFaces(people: readonly StagePerson[], opts: PlaceOptions): FacePlacement {
  const onStream = new Map<string, StagePerson>();
  const column: ColumnFace[] = [];
  const shown = new Set(opts.shownIds);
  const streamsOnStage = opts.layout === 'focus' || opts.layout === 'all';
  for (const person of people) {
    // docs/95 D9: you are the corner circle, in every layout.
    if (person.you) continue;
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
    // docs/95 OD19: a sharer's face rides their own screen, big or one of
    // several (the top right of its picture); only docking takes it off.
    // The big one first, so a streamer with two streams is drawn where the
    // eye is.
    if (opts.layout === 'all' && opts.docked) {
      column.push({ person, screen: true });
    } else {
      const big = opts.layout === 'focus' && opts.focusedId !== null && mine.includes(opts.focusedId);
      onStream.set(big ? opts.focusedId! : mine[0], person);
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
  // The face was dragged away from its default place (D28, D29): where
  // "Back to …" returns it. Null while it is there.
  moved: FaceHome | null;
}

// A dragged face's default place: the Focus column, or its tile's corner.
export type FaceHome = 'column' | 'corner';

// A face with nothing to offer has no menu and is not a control.
export function faceMenuHasParts(parts: FaceMenuParts): boolean {
  return parts.volume || parts.cameraHidden !== null || parts.docked !== null || parts.moved !== null;
}

// ---- Overflow ---------------------------------------------------------------

// How many bubbles of that size a column of the given height holds. Unknown
// height (0, as in jsdom) holds everyone.
export function columnCapacity(heightPx: number, bubblePx: number = BUBBLE_PX): number {
  if (!(heightPx > 0)) return Number.POSITIVE_INFINITY;
  const room = heightPx - COLUMN_TOP_PX - COLUMN_BOTTOM_PX;
  return Math.max(1, Math.floor((room + COLUMN_GAP_PX) / (bubblePx + COLUMN_GAP_PX)));
}

// How many tiles the phone's people page holds at the given height.
// The tallest a people-page tile grows (mobile review F10).
export const PHONE_TILE_MAX_PX = 240;

// A people-page tile's height: the free height shared by its rows (two tiles
// to a row), never under PHONE_TILE_HEIGHT_PX (what the capacity counts on)
// nor over PHONE_TILE_MAX_PX. An unknown height keeps the base size.
export function phoneTileHeight(availablePx: number, count: number): number {
  if (!(availablePx > 0) || count <= 0) return PHONE_TILE_HEIGHT_PX;
  const rows = Math.ceil(count / PHONE_TILE_COLUMNS);
  const share = Math.floor((availablePx - PHONE_TILE_GAP_PX * (rows - 1)) / rows);
  return Math.max(PHONE_TILE_HEIGHT_PX, Math.min(PHONE_TILE_MAX_PX, share));
}

export function phoneTileCapacity(heightPx: number): number {
  if (!(heightPx > 0)) return Number.POSITIVE_INFINITY;
  const rows = Math.max(1, Math.floor((heightPx + PHONE_TILE_GAP_PX) / (PHONE_TILE_HEIGHT_PX + PHONE_TILE_GAP_PX)));
  return rows * PHONE_TILE_COLUMNS;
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

// ---- The phone's face limit (OD12) ------------------------------------------

// The people whose camera a phone plays: at most `limit`, in the order given
// (the caller puts the speaker first). Everyone past it is drawn as initials.
export function cameraBudget(peopleByPriority: readonly StagePerson[], limit: number): Set<string> {
  const keys = new Set<string>();
  for (const p of peopleByPriority) {
    if (keys.size >= limit) break;
    if (p.camera) keys.add(p.key);
  }
  return keys;
}

// The phone's people page: everyone else on the stage as a tile (the caller
// leaves you out, docs/95 D9), streamers included (they carry a screen
// icon). People whose camera is past the limit
// go behind "+N" first, then whoever the page has no room for.
export function phonePeople(
  people: readonly StagePerson[],
  capacity: number,
  limit: number,
  speaking: (person: StagePerson) => boolean,
): Overflow<StagePerson> & { video: Set<string> } {
  const byPriority = [...people.filter(speaking), ...people.filter((p) => !speaking(p))];
  const video = cameraBudget(byPriority, limit);
  const past = people.filter((p) => p.camera && !video.has(p.key));
  const fits = people.filter((p) => !p.camera || video.has(p.key));
  // "+N" takes a place of its own as soon as anyone is behind it.
  const split = past.length > 0 ? pickVisible(fits, Math.max(0, Math.floor(capacity) - 1), speaking) : splitOverflow(fits, capacity, speaking);
  return { visible: split.visible, hidden: [...split.hidden, ...past], video };
}
