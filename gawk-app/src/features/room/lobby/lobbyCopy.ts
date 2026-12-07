// The words of the call lobby and the after-call screen (R91 CL9, docs/95
// §5.10), in one place and pinned by lobbyCopy.test.ts. Both screens show a
// room from outside it, from a peek (transport/room-peek.ts).

import type { RoomPeek } from '../../../transport/wire';

// ---- The lobby --------------------------------------------------------------

export const LOBBY_TITLE = 'Ready to join?';
export const LOBBY_JOIN_LABEL = 'Join call';
export const LOBBY_NAME_LABEL = 'What should we call you?';
// The nickname prompt's own sentence (NicknamePrompt.tsx), and its second
// half for a field left empty: the lobby has one button, so a guest is
// whoever joins without a name.
export const LOBBY_NAME_HINT =
  'Shown to the others in the room. Remembered in this browser; no account needed. Leave it empty to join as a guest.';
// Under the preview. The canvas says "Both are off until you turn them on"
// beside two toggles; the lobby has none, so it says where they are.
export const LOBBY_DEVICES_HINT =
  'Your microphone and camera are off until you turn them on in the call. Your browser asks the first time you do.';
// In a call with voice: what joining does (docs/95 OD4, OD15).
export const LOBBY_LISTENING_NOTICE =
  'You hear the call straight away. The others see you as listening until you unmute.';
// The same, for someone whose microphone was on in the last call and whose
// browser already allows it: they start unmuted (docs/95 D7).
export const LOBBY_MIC_ON_NOTICE = 'You hear the call straight away, and your microphone is on, as you left it.';
export const LOBBY_LOOKING = 'Opening the room…';

// ---- Diagnostics (R93, docs/97 D2) ------------------------------------------

// The quiet line under the button, in the lobby and on the start card.
// Ticked unless the person unticked it before; what it covers is every
// report the page makes while it is in the call (OD2).
export const DIAGNOSTICS_LABEL = 'Send anonymous diagnostics';
export const DIAGNOSTICS_LINK = 'What is sent';
// The panel "What is sent" opens (D15): what the collectors send, in two
// sentences, and the full terms behind a link for everything else.
export const DIAGNOSTICS_INFO = [
  'How the call is running for you: picture and sound quality, lag, dropouts and errors, whether your mic and camera are on, and your browser and system.',
  'Never what you say or show, your name or your IP address.',
] as const;
export const DIAGNOSTICS_TERMS_LINK = 'Full terms of use';

// ---- Starting a call (R93, docs/97 OD3) -------------------------------------

export const START_TITLE = 'Start a call';
export const START_LINE = 'You get a link to send. The call stays open while someone is in it.';
export const START_LABEL = 'Start call';
// The lobby's sentence, with the start card's own ending.
export const START_NAME_HINT =
  'Shown to the others in the room. Remembered in this browser; no account needed. Leave it empty to start as a guest.';

// Who is in the room, for the line beside the faces. Up to three names are
// said; past that the rest are counted.
export function whoIsHere(peek: Pick<RoomPeek, 'count' | 'names'>): string {
  const { count } = peek;
  const names = peek.names.filter((n) => n !== '');
  if (count <= 0) return 'Nobody is here yet.';
  if (names.length === 0) return count === 1 ? '1 person is here' : `${count} people are here`;
  if (count === 1) return `${names[0]} is here`;
  if (count === 2 && names.length >= 2) return `${names[0]} and ${names[1]} are here`;
  if (count === 3 && names.length >= 3) return `${names[0]}, ${names[1]} and ${names[2]} are here`;
  const said = names.slice(0, Math.min(2, names.length, count - 1));
  const others = count - said.length;
  return `${said.join(', ')} and ${others} ${others === 1 ? 'other' : 'others'} are here`;
}

// ---- A call that is over, seen from the lobby -------------------------------

export const CALL_OVER_CARD = {
  title: 'This call has ended',
  body: 'Everyone left, or the person who started it ended it. A call stays open only while someone is in it.',
};

// ---- After leaving ----------------------------------------------------------

export const LEFT_TITLE = 'You left the call';
export const REJOIN_LABEL = 'Rejoin';
export const BACK_TO_START_LABEL = 'Back to the start page';
export const LEFT_CALL_ENDED = 'The call has ended.';
export const LEFT_NOBODY = 'Nobody is in the call now.';

// How many are still in the call, for the line under the title.
export function stillThere(count: number): string {
  if (count <= 0) return LEFT_NOBODY;
  return count === 1 ? '1 person is still there' : `${count} people are still there`;
}
