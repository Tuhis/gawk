import { describe, expect, it } from 'vitest';
import { endedCard, errorCard, rejectionToast, removalToast } from './roomCopy';
import {
  ROOM_COMMAND_ATTACH,
  ROOM_COMMAND_END_ROOM,
  ROOM_DETACH_REASON_CREATOR,
  ROOM_DETACH_REASON_EXPIRED,
  ROOM_DETACH_REASON_PUBLISHER,
  ROOM_DETACH_REASON_ROOM_END,
  ROOM_END_REASON_CREATOR,
  ROOM_END_REASON_EMPTY,
  ROOM_END_REASON_OPERATOR,
  ROOM_REJECT_ALREADY_ATTACHED,
  ROOM_REJECT_BAD_PROOF,
  ROOM_REJECT_FORBIDDEN,
  ROOM_REJECT_LIMIT,
} from '../../transport/wire';

describe('room copy', () => {
  it('has a distinct ending for every reason, and a hedge for none', () => {
    const bodies = [ROOM_END_REASON_CREATOR, ROOM_END_REASON_OPERATOR, ROOM_END_REASON_EMPTY, null].map(
      (r) => endedCard(r).body,
    );
    expect(new Set(bodies).size).toBe(4);
    expect(endedCard(null).body).toMatch(/own codes/);
  });

  it('names every failure kind', () => {
    expect(errorCard('notFound').title).toBe('No such room');
    expect(errorCard('full').title).toBe('Room full');
    expect(errorCard('forbidden').title).toBe('Wrong room key');
    expect(errorCard('refused').title).toBe('Room not found or refused');
    expect(errorCard('lost').title).toBe('Lost the room');
  });

  it('words a removal by its reason, using the label when there is one', () => {
    expect(removalToast('tuhis', ROOM_DETACH_REASON_PUBLISHER)).toBe('tuhis’s stream left the room');
    expect(removalToast('', ROOM_DETACH_REASON_CREATOR)).toBe('A stream was removed by the room’s creator');
    expect(removalToast('x', ROOM_DETACH_REASON_EXPIRED)).toMatch(/went away/);
    expect(removalToast('x', ROOM_DETACH_REASON_ROOM_END)).toMatch(/ending/);
    expect(removalToast('x', 99)).toMatch(/removed from the room/);
  });

  it('words a rejection by command and reason, appending a non-redundant relay message', () => {
    expect(rejectionToast(ROOM_COMMAND_ATTACH, ROOM_REJECT_LIMIT, '')).toBe(
      'Couldn’t add the stream: the room is at its limit',
    );
    expect(rejectionToast(ROOM_COMMAND_ATTACH, ROOM_REJECT_BAD_PROOF, 'resume token mismatch')).toBe(
      'Couldn’t add the stream: the stream’s proof was refused (resume token mismatch)',
    );
    expect(rejectionToast(ROOM_COMMAND_END_ROOM, ROOM_REJECT_FORBIDDEN, '')).toMatch(/end the room: you’re not allowed/);
    expect(rejectionToast(ROOM_COMMAND_ATTACH, ROOM_REJECT_ALREADY_ATTACHED, '')).toMatch(/already in a room/);
    expect(rejectionToast(0x41, 99, '')).toBe('The room refused that: the server said no');
  });
});

// R89 (docs/93 §5.7, D18, D25, OD23).
describe('the call’s room words', () => {
  it('Share screen is the bar’s name for starting a stream', async () => {
    const { SHARE_SCREEN_LABEL } = await import('./roomCopy');
    expect(SHARE_SCREEN_LABEL).toBe('Share screen');
  });

  it('a share in progress reads Starting… then Stop sharing, and a failed one says why', async () => {
    const { SHARING_STARTING_LABEL, STOP_SHARING_LABEL, shareFailedNote } = await import('./roomCopy');
    expect(SHARING_STARTING_LABEL).toBe('Starting…');
    expect(STOP_SHARING_LABEL).toBe('Stop sharing');
    expect(shareFailedNote('  Relay unreachable ')).toEqual({ text: 'Couldn’t share your screen', note: 'Relay unreachable' });
    expect(shareFailedNote('')).toEqual({ text: 'Couldn’t share your screen' });
  });

  it('names the phone’s two pages', async () => {
    const { PAGES_LABEL, PEOPLE_PAGE_LABEL, STREAM_PAGE_LABEL } = await import('./roomCopy');
    expect([PAGES_LABEL, STREAM_PAGE_LABEL, PEOPLE_PAGE_LABEL]).toEqual(['Pages', 'Stream', 'People']);
  });
});

// R91 (docs/95 §5.4, §5.7): the words of starting a call.
describe('the call’s words (R91)', () => {
  it('pins the start page’s heading and link, and the invite card', async () => {
    const c = await import('./roomCopy');
    expect(c.JOIN_WITH_CODE_HEADING).toBe('Join with a code');
    expect(c.START_CALL_LABEL).toBe('Start a call');
    expect(c.INVITE_CARD).toEqual({
      title: 'Invite people',
      body: 'Anyone with the link can join. The call stays open while someone is in it.',
    });
    expect(c.COPY_LINK_LABEL).toBe('Copy link');
    expect(c.SHARE_LINK_LABEL).toBe('Share link');
  });

  it('a readable 404 and 429 each have their line', async () => {
    const { callErrorCard } = await import('./roomCopy');
    expect(callErrorCard('notFound', false).body).toBe('This server doesn’t offer calls.');
    expect(callErrorCard('full', false).body).toBe(
      'This server has as many calls open as it allows. Try again in a moment.',
    );
  });

  // A browser hides the status of a refused WebTransport CONNECT, and the
  // relay refuses a call before the upgrade: 404 and 429 arrive as one kind.
  it('a hidden refusal names both causes instead of guessing one, and the secret when one was sent', async () => {
    const { callErrorCard } = await import('./roomCopy');
    expect(callErrorCard('refused', false).body).toBe(
      'Couldn’t start a call on this server. It may not offer calls, or it has as many open as it allows.',
    );
    expect(callErrorCard('refused', true).body).toBe(
      'Couldn’t start a call on this server. It may not offer calls, or it has as many open as it allows. The secret may also be wrong.',
    );
    expect(callErrorCard('forbidden', true).body).toMatch(/secret may also be wrong/);
    expect(callErrorCard('refused', false).title).toBe(callErrorCard('notFound', false).title);
  });

  it('an unreachable server or a lost call keeps the room’s own card', async () => {
    const { callErrorCard } = await import('./roomCopy');
    expect(callErrorCard('unreachable', false)).toEqual(errorCard('unreachable'));
    expect(callErrorCard('lost', false)).toEqual(errorCard('lost'));
  });

  it('no call line carries a straight apostrophe', async () => {
    const c = await import('./roomCopy');
    for (const line of [c.CALLS_NOT_OFFERED, c.CALLS_AT_LIMIT, c.CALL_REFUSED, c.CALL_REFUSED_WITH_SECRET, c.CALL_SECRET_NOTE, c.CALL_STARTING, c.INVITE_CARD.body]) {
      expect(line).not.toContain("'");
    }
  });

  // R91 CL6 to CL8 (docs/95 §5.7): the stage's switch, the Share split and
  // the bar's exit.
  it('pins the call’s stage and bar words', async () => {
    const c = await import('./roomCopy');
    expect(c.ALL_SCREENS_LABEL).toBe('All screens');
    expect(c.ONE_BIG_LABEL).toBe('One big');
    expect(c.SCREENS_LABEL).toBe('Screens');
    expect(c.MORE_SHARE_LABEL).toBe('More ways to share');
    expect(c.SHARE_FROM_BROWSER_LABEL).toBe('Share from this browser');
    expect(c.SHARE_FROM_DESKTOP_LABEL).toBe('Share from the desktop app');
    expect(c.LEAVE_LABEL).toBe('Leave');
    expect(c.MIC_SETTINGS_MENU_LABEL).toBe('Microphone settings…');
  });

  it('the two ways to share are told apart, and neither is the main button’s label', async () => {
    const c = await import('./roomCopy');
    expect(new Set([c.SHARE_SCREEN_LABEL, c.SHARE_FROM_BROWSER_LABEL, c.SHARE_FROM_DESKTOP_LABEL]).size).toBe(3);
    expect(c.ALL_SCREENS_LABEL).not.toBe(c.ONE_BIG_LABEL);
  });

  it('no new call word carries a straight apostrophe or three dots for an ellipsis', async () => {
    const c = await import('./roomCopy');
    for (const line of [
      c.ALL_SCREENS_LABEL,
      c.ONE_BIG_LABEL,
      c.SCREENS_LABEL,
      c.MORE_SHARE_LABEL,
      c.SHARE_FROM_BROWSER_LABEL,
      c.SHARE_FROM_DESKTOP_LABEL,
      c.LEAVE_LABEL,
      c.MIC_SETTINGS_MENU_LABEL,
    ]) {
      expect(line).not.toContain("'");
      expect(line).not.toContain('...');
    }
  });
});

// ---- R97 (docs/100 §5.4, §5.11, D15): the words the canvas fixes ----------

import * as askCopy from './roomCopy';
import {
  ROOM_COMMAND_ADMIT as AJ_ADMIT,
  ROOM_KNOCK_OUTCOME_CANCELLED,
  ROOM_KNOCK_OUTCOME_DECLINED,
  ROOM_KNOCK_OUTCOME_EXPIRED,
  ROOM_KNOCK_OUTCOME_LET_IN,
  ROOM_REJECT_GONE,
  ROOM_SHARE_ENDED_BROWSER,
  ROOM_SHARE_ENDED_LEFT,
  ROOM_SHARE_ENDED_REMOVED,
  ROOM_SHARE_ENDED_REPLACED,
  ROOM_SHARE_ENDED_STOPPED,
  ROOM_SHARE_ENDED_TO_DESKTOP,
} from '../../transport/wire';

describe('Ask to join copy, inside the call (R97 AJ7)', () => {
  it('pins the prompt and its fold', () => {
    expect(askCopy.knockWantsToJoin('Mikko')).toBe('Mikko wants to join');
    expect(askCopy.knocksWantToJoin(3)).toBe('3 people want to join');
    expect(askCopy.KNOCK_ANYONE_LINE).toBe('Anyone here can let them in');
    expect(askCopy.LET_IN_LABEL).toBe('Let in');
    expect(askCopy.DECLINE_LABEL).toBe('Decline');
    expect(askCopy.SEE_WHO_LABEL).toBe('See who');
  });

  it('pins the hidden tab title (D16)', () => {
    expect(askCopy.knockTabTitle(['Mikko'])).toBe('(1) Mikko wants to join');
    expect(askCopy.knockTabTitle(['Mikko', 'Liisa', 'Pekka'])).toBe('(3) 3 people want to join');
  });

  it('pins the Waiting section', () => {
    expect(askCopy.waitingTitle(3)).toBe('Waiting · 3');
    expect(askCopy.LET_EVERYONE_IN_LABEL).toBe('Let everyone in');
    expect(askCopy.ASKED_BEFORE).toBe('asked before');
    expect(askCopy.waitedLabel(0)).toBe('just now');
    expect(askCopy.waitedLabel(59)).toBe('just now');
    expect(askCopy.waitedLabel(60)).toBe('1 min');
    expect(askCopy.waitedLabel(185)).toBe('3 min');
  });

  it('names who answered, and nobody for an outcome nobody chose', () => {
    expect(askCopy.knockAnswerLine('Kimmo', 'Sanna', ROOM_KNOCK_OUTCOME_LET_IN)).toBe('Kimmo let Sanna in.');
    expect(askCopy.knockAnswerLine('Kimmo', 'Pekka', ROOM_KNOCK_OUTCOME_DECLINED)).toBe('Kimmo declined Pekka.');
    expect(askCopy.knockAnswerLine('You', 'Pekka', ROOM_KNOCK_OUTCOME_LET_IN)).toBe('You let Pekka in.');
    expect(askCopy.knockAnswerLine('', 'Pekka', ROOM_KNOCK_OUTCOME_CANCELLED)).toBeNull();
    expect(askCopy.knockAnswerLine('', 'Pekka', ROOM_KNOCK_OUTCOME_EXPIRED)).toBeNull();
  });

  it('pins the keepers’ switch, with the static room’s ending (D26)', () => {
    expect(askCopy.ASK_SWITCH_LABEL).toBe('Ask to join');
    expect(askCopy.askSwitchLine(false)).toBe(
      'New people ask first, and anyone in the call can let them in. Only you can change this. Turning it off lets in everyone waiting.',
    );
    expect(askCopy.askSwitchLine(true)).toMatch(/Only people with the room's secret can change this\.$/);
    expect(askCopy.askSwitchLine(true)).not.toMatch(/Only you/);
  });

  it('pins Remove from call', () => {
    expect(askCopy.REMOVE_LABEL).toBe('Remove from call');
    expect(askCopy.REMOVE_LINE).toBe("They leave, and the link alone doesn't bring them back: they have to ask again.");
  });

  it('pins the invite card lines (D15)', () => {
    expect(askCopy.INVITE_ASK_ON).toBe('People with the link ask to join. Anyone in the call can let them in.');
    expect(askCopy.INVITE_ASK_UNSUPPORTED).toBe(
      "This server doesn't support Ask to join. Anyone with the link can join.",
    );
  });

  it('says Gone as its own reason', () => {
    expect(rejectionToast(AJ_ADMIT, ROOM_REJECT_GONE, '')).toBe('Couldn’t let them in: they’re no longer there');
  });

  it('never says verified or invited only (docs/100 §6)', () => {
    for (const v of Object.values(askCopy)) {
      const text = typeof v === 'string' ? v : '';
      expect(text).not.toMatch(/verified/i);
      expect(text).not.toMatch(/only invited/i);
    }
  });
});

describe('the desktop share copy (R97 AJ11)', () => {
  it('pins the call bar’s name and every ending', () => {
    expect(askCopy.SHARING_FROM_DESKTOP).toBe('Sharing from the desktop app');
    expect(askCopy.shareEndedNote(ROOM_SHARE_ENDED_BROWSER)).toBe('Your desktop app stopped sharing.');
    expect(askCopy.shareEndedNote(ROOM_SHARE_ENDED_TO_DESKTOP)).toBe('Your screen moved to the desktop app.');
    const all = [
      ROOM_SHARE_ENDED_BROWSER,
      ROOM_SHARE_ENDED_STOPPED,
      ROOM_SHARE_ENDED_LEFT,
      ROOM_SHARE_ENDED_REMOVED,
      ROOM_SHARE_ENDED_REPLACED,
      ROOM_SHARE_ENDED_TO_DESKTOP,
    ].map(askCopy.shareEndedNote);
    expect(new Set(all).size).toBe(6);
  });
});
