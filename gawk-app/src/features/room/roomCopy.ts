// Every sentence the room view can show for a relay state, in one pure module
// so each has a test and no component inlines a second wording. Room codes are
// deliberately absent from every diagnostic string here: the code is a
// joinable secret and these lines end up
// in logs and pasted diagnostics; only the on-screen chrome shows it.

import { NOTHING_SHARED_BLOCKED, NOTHING_SHARED_TITLE, SYSTEM_BLOCKED_ERROR } from '../broadcaster/captureGuidance';
import type { RoomFailureKind } from '../../transport/room-session';
import {
  ROOM_COMMAND_ADMIT,
  ROOM_COMMAND_CLAIM_SHARE,
  ROOM_COMMAND_DECLINE,
  ROOM_COMMAND_REMOVE,
  ROOM_COMMAND_SET_ASK_TO_JOIN,
  ROOM_COMMAND_SHARE_HANDOFF,
  ROOM_COMMAND_ATTACH,
  ROOM_COMMAND_DETACH,
  ROOM_COMMAND_END_ROOM,
  ROOM_COMMAND_SET_NICKNAME,
  ROOM_DETACH_REASON_CREATOR,
  ROOM_DETACH_REASON_EXPIRED,
  ROOM_DETACH_REASON_PUBLISHER,
  ROOM_DETACH_REASON_ROOM_END,
  ROOM_END_REASON_CREATOR,
  ROOM_END_REASON_EMPTY,
  ROOM_END_REASON_OPERATOR,
  ROOM_KNOCK_OUTCOME_DECLINED,
  ROOM_KNOCK_OUTCOME_LET_IN,
  ROOM_REJECT_ALREADY_ATTACHED,
  ROOM_REJECT_GONE,
  ROOM_SHARE_ENDED_BROWSER,
  ROOM_SHARE_ENDED_LEFT,
  ROOM_SHARE_ENDED_REMOVED,
  ROOM_SHARE_ENDED_REPLACED,
  ROOM_SHARE_ENDED_STOPPED,
  ROOM_SHARE_ENDED_TO_DESKTOP,
  ROOM_REJECT_BAD_PROOF,
  ROOM_REJECT_FORBIDDEN,
  ROOM_REJECT_LIMIT,
  ROOM_REJECT_NOT_FOUND,
  ROOM_REJECT_UNAVAILABLE,
  ROOM_REJECT_UNSUPPORTED,
} from '../../transport/wire';

export interface Card {
  title: string;
  body: string;
}

// The line a broadcaster needs under any "you're out of the room" card: the
// room never owned the broadcast, so leaving it costs the stream nothing.
export const OWN_STREAM_LIVE_NOTE = 'Your stream is still live on its own code.';

// 4007: the room ended. `reason` is what the preceding RoomEnding said, or
// null when the close arrived without one (a reconnect into a gone room).
// `ownStream`: the reader is a broadcaster whose stream was in the room.
export function endedCard(reason: number | null, ownStream = false): Card {
  const card = endedCardFor(reason);
  return ownStream ? { title: card.title, body: `${card.body} ${OWN_STREAM_LIVE_NOTE}` } : card;
}

function endedCardFor(reason: number | null): Card {
  switch (reason) {
    case ROOM_END_REASON_CREATOR:
      return { title: 'Room ended', body: 'The room was ended by its creator.' };
    case ROOM_END_REASON_OPERATOR:
      return { title: 'Room ended', body: 'The room was closed by the operator.' };
    case ROOM_END_REASON_EMPTY:
      return { title: 'Room ended', body: 'Everyone left, so the room closed.' };
    default:
      return { title: 'Room ended', body: 'This room is over. Any streams that were in it keep working by their own codes.' };
  }
}

export function errorCard(kind: RoomFailureKind): Card {
  switch (kind) {
    case 'notFound':
      return { title: 'No such room', body: 'Nothing is at this code right now. Check it, or ask for a fresh link.' };
    case 'full':
      return { title: 'Room full', body: 'This room has reached its participant limit. Try again in a moment.' };
    case 'forbidden':
      return {
        title: 'Wrong room key',
        body: 'This room refused the key in your link. Ask the room’s owner for a current link.',
      };
    case 'refused':
      return {
        title: 'Room not found or refused',
        body: 'The server didn’t let this session in. The code may be wrong, the room may have ended, or rooms may be off on this server.',
      };
    case 'unreachable':
      return {
        title: 'Couldn’t reach the server',
        body: 'The server didn’t answer. Check your connection and try again in a moment.',
      };
    case 'lost':
      return {
        title: 'Lost the room',
        body: 'The connection dropped and couldn’t be restored. The streams may still be live — try again in a moment.',
      };
  }
}

// The creator detached OUR stream. Not a toast: the broadcaster is left in a
// room their stream is no longer part of, which is worth stopping them for.
export const OWN_REMOVED_CARD: Card = {
  title: 'Your stream was removed from the room',
  body: `The room’s creator removed it. ${OWN_STREAM_LIVE_NOTE}`,
};

// The toast for an attachment the relay removed.
export function removalToast(label: string, reason: number): string {
  const who = label !== '' ? `${label}’s stream` : 'A stream';
  switch (reason) {
    case ROOM_DETACH_REASON_PUBLISHER:
      return `${who} left the room`;
    case ROOM_DETACH_REASON_CREATOR:
      return `${who} was removed by the room’s creator`;
    case ROOM_DETACH_REASON_EXPIRED:
      return `${who} went away and was removed`;
    case ROOM_DETACH_REASON_ROOM_END:
      return `${who} was removed — the room is ending`;
    default:
      return `${who} was removed from the room`;
  }
}

function commandName(command: number): string {
  switch (command) {
    case ROOM_COMMAND_ATTACH:
      return 'Couldn’t add the stream';
    case ROOM_COMMAND_DETACH:
      return 'Couldn’t remove the stream';
    case ROOM_COMMAND_SET_NICKNAME:
      return 'Couldn’t change the name';
    case ROOM_COMMAND_END_ROOM:
      return 'Couldn’t end the room';
    case ROOM_COMMAND_ADMIT:
      return 'Couldn’t let them in';
    case ROOM_COMMAND_DECLINE:
      return 'Couldn’t decline';
    case ROOM_COMMAND_SET_ASK_TO_JOIN:
      return 'Couldn’t change Ask to join';
    case ROOM_COMMAND_REMOVE:
      return 'Couldn’t remove them';
    case ROOM_COMMAND_SHARE_HANDOFF:
    case ROOM_COMMAND_CLAIM_SHARE:
      return 'Couldn’t share from the desktop app';
    default:
      return 'The room refused that';
  }
}

// A CommandRejected event, as one line. The relay's own message is appended
// when it adds something (it never carries a code).
export function rejectionToast(command: number, reason: number, message: string): string {
  const head = commandName(command);
  let why: string;
  switch (reason) {
    case ROOM_REJECT_LIMIT:
      why = 'the room is at its limit';
      break;
    case ROOM_REJECT_BAD_PROOF:
      why = 'the stream’s proof was refused';
      break;
    case ROOM_REJECT_NOT_FOUND:
      why = 'nothing by that id is here';
      break;
    case ROOM_REJECT_FORBIDDEN:
      why = 'you’re not allowed to';
      break;
    case ROOM_REJECT_ALREADY_ATTACHED:
      why = 'that stream is already in a room';
      break;
    case ROOM_REJECT_UNSUPPORTED:
      why = 'this server doesn’t support it';
      break;
    case ROOM_REJECT_UNAVAILABLE:
      why = 'the server can’t right now';
      break;
    case ROOM_REJECT_GONE:
      why = 'they’re no longer there';
      break;
    default:
      why = 'the server said no';
  }
  const trimmed = message.trim();
  return trimmed !== '' && trimmed.toLowerCase() !== why ? `${head}: ${why} (${trimmed})` : `${head}: ${why}`;
}

// R86 (docs/90): the What to show pill and its popover.
export const VISIBILITY_TITLE = 'What to show';
export const VISIBILITY_OPTIONS = {
  all: { label: 'All streams', note: 'Everyone in the room, new streams too' },
  some: { label: 'Choose', note: 'Hidden streams don’t download' },
  // D2: the note carries the old name, so returning users find it.
  none: { label: 'None', note: 'Hide videos · nothing downloads' },
  preview: { label: 'Preview only', note: 'Just your own screen · nothing downloads' },
} as const;
export const VISIBILITY_KEYS_NOTE = 'Shift+1–4 hides or shows a stream';

// None: the stage is empty on purpose.
export const HIDDEN_CARD: Card = {
  title: 'You’re still in the room',
  body: 'Nothing is downloading. Show every stream, or choose the ones to watch.',
};

// Choose with every stream unticked (D10).
export const NONE_CHOSEN_CARD: Card = {
  title: 'No streams chosen',
  body: 'Nothing is downloading. Only you see which streams you hide.',
};

export const EMPTY_ROOM_CARD: Card = {
  title: 'Nobody is streaming yet',
  body: 'You’re in the room. Streams appear here the moment someone starts one.',
};

// The same quiet stage in a call, whose bar below has the camera and the
// screen.
export const EMPTY_CALL_CARD: Card = {
  title: 'Nobody is sharing yet',
  body: 'You’re in the call. Turn on your camera or share your screen with the buttons below.',
};

// A gated static room admitted us as a watcher but withheld the attach grant,
// so ROOM_STATE_FLAG_ATTACH_OK is clear and the own broadcast is not on the
// stage. Nothing on the wire says this (the attach is never sent, so no
// CommandRejected comes back); this copy is the state's only visible form.
export const ATTACH_GATED_CARD: Card = {
  title: 'Your stream isn’t in this room',
  body: 'This room needs an attach secret before it will carry your stream. You’re in the room and can watch; ask whoever set it up for the secret.',
};

export const ATTACH_GATED_PILL = 'Your stream isn’t in this room — it needs an attach secret';

// The dial we made WITH a secret came back refused. The browser cannot see
// which status it was — `WebTransportError` carries no HTTP code, so 403
// (wrong secret) and 404 (no such room) are one error in JS, the same
// blindness the viewer's join copy hedges around. But we know something the
// generic card does not: a secret was just supplied, which makes it the
// likeliest cause and worth naming, while still allowing for the code.
export const ATTACH_REFUSED_CARD: Card = {
  title: 'That secret didn’t work',
  body: 'The room refused it. Check the secret and try again — the room code could also be wrong. Your stream is still running either way.',
};

// The toast for a copied room link. Its second line says the room code
// reveals the codes of the streams in it, at the moment of sharing, which is
// when it matters.
export const LINK_COPIED_TOAST = {
  text: 'Room link copied',
  note: 'Anyone with it can also see the codes of the streams in it.',
};

export const RECONNECTING_NOTE = 'Reconnecting to the room…';
export const DRAINING_NOTE = 'Room server is updating — reconnecting…';

// The Creator chip's help. What the creator token grants: detach any
// attachment and end the room. Not
// people — there is no command that removes a participant — and a removed
// stream keeps running and may be attached again, so the copy says so
// rather than promising a kick.
export const CREATOR_HELP = {
  title: 'You created this room',
  points: [
    'Remove any stream from the room with the × on its row under People. It keeps running on its own code, and its streamer can add it back.',
    'End the room for everyone from the bottom of People.',
    'You can’t remove people who are only watching — anyone with the room link can join.',
  ],
};

// R89 (docs/93 D18, §5.7): the call bar's Share screen. Since 2026-12-05 it
// shares from the room view itself, so the call goes on (useRoomScreenShare).
export const SHARE_SCREEN_LABEL = 'Share screen';
export const STOP_SHARING_LABEL = 'Stop sharing';
export const SHARING_STARTING_LABEL = 'Starting…';
// The publish-secret prompt's button when it stands before a share.
export const SHARE_SECRET_SUBMIT_LABEL = 'Share screen';

// The toasts when the browser's share prompt ended without a screen.
export const SHARE_NOTHING_NOTE = {
  text: NOTHING_SHARED_TITLE,
  note: `No screen was chosen. ${NOTHING_SHARED_BLOCKED}`,
};
export const SHARE_BLOCKED_NOTE = { text: 'Couldn’t share your screen', note: SYSTEM_BLOCKED_ERROR };

// The toast when a share does not start or ends on a failure. The cause is
// the pipeline's message, as the broadcaster page's error card shows it.
export function shareFailedNote(cause: string): { text: string; note?: string } {
  const c = cause.trim();
  return c === '' ? { text: 'Couldn’t share your screen' } : { text: 'Couldn’t share your screen', note: c };
}

// "Start streaming here" (docs/44 §4.8, revision 2026-12-30): everything
// before the stream is a dialog over the room. A gated static room's secret
// is asked first and checked by the relay before the picker opens, so no
// stream ever runs that the room won't carry.
export const START_SECRET_TITLE = 'This room needs a secret';
export const START_SECRET_BODY = 'You need the room’s secret to stream here. Whoever set the room up has it.';
// Said beside the button too, before anyone presses it.
export const START_SECRET_HINT = 'Needs the room’s secret';
// In the dialog, which stays open for another try.
export const START_SECRET_REFUSED = 'That secret didn’t work. Check it with whoever set the room up.';
// A party wall seen from another relay (docs/76 item 33): it has no secret.
export const START_SECRET_NONE =
  'No secret will help: this room only takes streams from its own local relay. Join from the network it’s on to stream here.';
export const START_SECRET_UNCHECKED = 'The server didn’t answer, so the secret couldn’t be checked. Try again in a moment.';
export function secretError(answer: 'wrong' | 'unavailable' | 'closed'): string {
  if (answer === 'wrong') return START_SECRET_REFUSED;
  return answer === 'closed' ? START_SECRET_NONE : START_SECRET_UNCHECKED;
}
export const START_DIALOG_TITLE = 'Start streaming here';
export const START_DIALOG_BUTTON = 'Choose what to share';
export const START_DIALOG_BODY = 'Share a screen or window with everyone in this room.';
export const START_DIALOG_BODY_PHONE = 'Share your screen with everyone in this room.';
export const START_DIALOG_BODY_PHONE_SILENT = 'Share your screen, without sound, with everyone in this room.';
// A refused connect with a publish secret sent: the browser hides the reason,
// and the secret is the likeliest.
export const PUBLISH_SECRET_REFUSED = 'The server refused the connection. The publish secret may be wrong.';
export const START_JOINING = 'Joining with the secret…';

export interface ShareNote {
  text: string;
  note?: string;
}
export const HIDDEN_STOPPED: ShareNote = {
  text: 'Your stream stopped',
  note: 'This window was hidden or covered for 5 minutes with no video.',
};

// R89 CM6 (docs/93 OD23): the phone's two pages.
export const PAGES_LABEL = 'Pages';
export const STREAM_PAGE_LABEL = 'Stream';
export const PEOPLE_PAGE_LABEL = 'People';
// Several screens on a phone (docs/95 CL13; canvas board S3): the tabs under
// the one screen that is showing, and the line under them.
export const PHONE_SCREENS_LABEL = 'Shared screens';
export const PHONE_SCREENS_HINT = 'Swipe the screen to switch. Turn the phone to fill it.';

// ---- R91 calls (docs/95 §5.4, §5.7) ----------------------------------------

// The start page: the code boxes' heading, and the quiet link beside
// "Start a stream" (OD1).
export const JOIN_WITH_CODE_HEADING = 'Join with a code';
export const START_CALL_LABEL = 'Start a call';
// The publish-secret prompt when it stands before a call (D3 b).
export const CALL_SECRET_NOTE = 'This server requires a secret to start a call.';

// The spinner while the relay makes the call's room.
export const CALL_STARTING = 'Starting the call…';

// Alone in a call: the stage's card is the way to get someone else in.
export const INVITE_CARD: Card = {
  title: 'Invite people',
  body: 'Anyone with the link can join. The call stays open while someone is in it.',
};
// The card's QR code of the same link (CL12): its accessible name and the
// two lines beside it.
export const INVITE_SCAN = {
  label: 'QR code for the call link',
  title: 'Or scan with a phone',
  body: 'It opens in the phone’s browser. The code also works on the start page.',
};
export const COPY_LINK_LABEL = 'Copy link';
export const SHARE_LINK_LABEL = 'Share link';

// Why a call did not start. The relay answers /room/new?call=1 with 404
// (no calls here) or 429 (a cap) BEFORE the WebTransport upgrade, and a
// browser hides the status of a refused CONNECT: both, and a wrong secret's
// 403, reach the app as the one kind 'refused'. So the two exact lines are
// shown only where the status is readable (a close code after the upgrade,
// kinds 'notFound' and 'full'), and a hidden refusal gets one line that
// names both causes rather than guessing one.
export const CALLS_NOT_OFFERED = 'This server doesn’t offer calls.';
export const CALLS_AT_LIMIT = 'This server has as many calls open as it allows. Try again in a moment.';
export const CALL_REFUSED =
  'Couldn’t start a call on this server. It may not offer calls, or it has as many open as it allows.';
// With a secret sent, a wrong one is a third cause the same answer hides.
export const CALL_REFUSED_WITH_SECRET = `${CALL_REFUSED} The secret may also be wrong.`;
const CALL_FAILED_TITLE = 'Call not started';

// The error card of a call that never started (the mint failed). A call that
// started and then failed is a room like any other: errorCard.
export function callErrorCard(kind: RoomFailureKind, secretSent: boolean): Card {
  switch (kind) {
    case 'notFound':
      return { title: CALL_FAILED_TITLE, body: CALLS_NOT_OFFERED };
    case 'full':
      return { title: CALL_FAILED_TITLE, body: CALLS_AT_LIMIT };
    case 'refused':
    case 'forbidden':
      return { title: CALL_FAILED_TITLE, body: secretSent ? CALL_REFUSED_WITH_SECRET : CALL_REFUSED };
    default:
      return errorCard(kind);
  }
}

// ---- R91 calls: the stage, the bar and the footer (docs/95 §5.5 to §5.7) ---

// With two or more screens on the stage, the footer's two-way switch (D8):
// every screen side by side, or one of them big.
export const SCREENS_LABEL = 'Screens';
export const ALL_SCREENS_LABEL = 'All screens';
export const ONE_BIG_LABEL = 'One big';

// The call bar's Share screen is a split button (OD10, D11): its arrow's
// name, and the two ways it offers. The desktop one opens the app and stays
// in the call.
export const MORE_SHARE_LABEL = 'More ways to share';
export const SHARE_FROM_BROWSER_LABEL = 'Share from this browser';
export const SHARE_FROM_DESKTOP_LABEL = 'Share from the desktop app';

// ---- R99 An OBS stream in a room (docs/102 §5; canvas boards 1-6) ---------

// The Share arrow's third way, and its line: the key it will use, or that
// there is none yet (the OBS page then opens in a new tab).
export const SHARE_FROM_OBS_LABEL = 'Share from OBS';
export function obsShareNote(code: string | null): string {
  return code !== null ? `Your OBS key on this server, ${code}` : 'Get a stream key first';
}
// A room that is not a call: the empty card and People's foot, beside
// "…or in the desktop app".
export const START_FROM_OBS_LABEL = '…or from OBS';
// While live, the call bar's Stop sharing names where the screen comes from.
export const SHARING_FROM_OBS = 'Sharing from OBS';
// Armed and not live: the call bar's button, and its popover.
export const OBS_WAITING_LABEL = 'Waiting for OBS';
export const OBS_PROBLEM_LABEL = 'OBS: check settings';
export const OBS_WAITING_TITLE = 'Waiting for OBS…';
export function obsWaitingBody(call: boolean): string {
  return call
    ? 'Press Start Streaming in OBS. Your stream becomes your screen in the call the moment it’s live, and again each time you start, while this call is open here.'
    : 'Press Start Streaming in OBS. Your stream joins the room the moment it’s live, and again each time you start, while this room is open here.';
}
export const OBS_NO_KEY_TITLE = 'Get a stream key';
export const OBS_NO_KEY_BODY =
  'Create one on the OBS page, set up OBS, then press Start Streaming. This page picks the key up by itself.';
export const OBS_PAGE_LABEL = 'OBS page';
export const OBS_CANCEL_LABEL = 'Cancel';
// OBS's Stop Streaming took the stream out (R78); the view stays armed.
export function obsStoppedToast(call: boolean): string {
  return call
    ? 'OBS stopped streaming. You’re back on screen when it starts again.'
    : 'OBS stopped streaming. Your stream is back in the room when it starts again.';
}
// Stop sharing (or Detach) took it out: gawk can't stop OBS.
export function obsLeftToast(call: boolean, code: string): { text: string; note: string } {
  return {
    text: call ? 'Your OBS stream left the call.' : 'Your OBS stream left the room.',
    note: `OBS is still streaming on ${code}. Stop Streaming in OBS ends it.`,
  };
}

// The call bar's exit (OD11). The footer's own, in every other room, says
// the same.
export const LEAVE_LABEL = 'Leave';
export const LEAVE_HOSTED_TITLE = 'Leave the room (your stream keeps going)';

// A phone's ⋮ in a call: its bar has no room for the microphone's caret.
export const MIC_SETTINGS_MENU_LABEL = 'Microphone settings…';

// ---- R97 Ask to join, inside the call (docs/100 §5.4; canvas boards 7-9) ---

// The prompt under the header: one knock, or two and more folded into one.
export function knockWantsToJoin(name: string): string {
  return `${name} wants to join`;
}
export function knocksWantToJoin(count: number): string {
  return `${count} people want to join`;
}
export const KNOCK_ANYONE_LINE = 'Anyone here can let them in';
export const LET_IN_LABEL = 'Let in';
export const DECLINE_LABEL = 'Decline';
export const SEE_WHO_LABEL = 'See who';
export function declineNameLabel(name: string): string {
  return `Decline ${name}`;
}
export function letInNameLabel(name: string): string {
  return `Let ${name} in`;
}

// The tab's title while it is hidden and someone waits (D16).
export function knockTabTitle(names: readonly string[]): string {
  const n = names.length;
  return `(${n}) ${n === 1 ? knockWantsToJoin(names[0]) : knocksWantToJoin(n)}`;
}

// The People button's name with someone waiting (the badge's words).
export function peopleWaitingLabel(base: string, count: number): string {
  return `${base}, ${count} waiting`;
}

// People's Waiting section.
export function waitingTitle(count: number): string {
  return `Waiting · ${count}`;
}
export const LET_EVERYONE_IN_LABEL = 'Let everyone in';
export const ASKED_BEFORE = 'asked before';
// How long a knock has waited, as a row says it.
export function waitedLabel(seconds: number): string {
  if (seconds < 60) return 'just now';
  return `${Math.floor(seconds / 60)} min`;
}

// The line under the list for a few seconds after an answer. `by` is who
// answered ('You' for this participant); null for an outcome nobody chose.
export function knockAnswerLine(by: string, name: string, outcome: number): string | null {
  if (name === '' || by === '') return null;
  if (outcome === ROOM_KNOCK_OUTCOME_LET_IN) return `${by} let ${name} in.`;
  if (outcome === ROOM_KNOCK_OUTCOME_DECLINED) return `${by} declined ${name}.`;
  return null;
}
export const ANSWER_BY_YOU = 'You';

// The keepers' switch at the top of People (D26). A static room's keepers
// are the holders of its secret.
export const ASK_SWITCH_LABEL = 'Ask to join';
export function askSwitchLine(staticRoom: boolean): string {
  return staticRoom
    ? "New people ask first, and anyone in the call can let them in. Turning it off lets in everyone waiting. Only people with the room's secret can change this."
    : 'New people ask first, and anyone in the call can let them in. Only you can change this. Turning it off lets in everyone waiting.';
}

// Remove from call (D13, OD4): a person's row menu, and its confirm.
export const REMOVE_LABEL = 'Remove from call';
export const REMOVE_LINE = "They leave, and the link alone doesn't bring them back: they have to ask again.";
export function removeConfirmTitle(name: string): string {
  return `Remove ${name} from the call?`;
}
export const REMOVE_CONFIRM_LABEL = 'Remove';
export const CANCEL_LABEL = 'Cancel';
export function personMenuLabel(name: string): string {
  return `More for ${name}`;
}

// The invite card of a call the creator asked to ask (D15): what the relay
// made of it.
export const INVITE_ASK_ON = 'People with the link ask to join. Anyone in the call can let them in.';
export const INVITE_ASK_UNSUPPORTED = "This server doesn't support Ask to join. Anyone with the link can join.";

// ---- R97 the desktop share (docs/100 §5.11, D21, D22) ----------------------

// The call bar's Stop sharing while the desktop app shares: its tooltip and
// accessible name.
export const SHARING_FROM_DESKTOP = 'Sharing from the desktop app';

// The toast for each way a desktop share ends, as the person in the call
// sees it.
export function shareEndedNote(reason: number): string {
  switch (reason) {
    case ROOM_SHARE_ENDED_BROWSER:
      return 'Your desktop app stopped sharing.';
    case ROOM_SHARE_ENDED_STOPPED:
      return 'You stopped sharing from the desktop app.';
    case ROOM_SHARE_ENDED_LEFT:
      return 'Your desktop app stopped sharing when you left the call.';
    case ROOM_SHARE_ENDED_REMOVED:
      return 'Your desktop app stopped sharing: you were removed from the call.';
    case ROOM_SHARE_ENDED_REPLACED:
      return 'A new share from the desktop app replaced the last one.';
    case ROOM_SHARE_ENDED_TO_DESKTOP:
      return 'Your screen moved to the desktop app.';
    default:
      return 'Your desktop app stopped sharing.';
  }
}
