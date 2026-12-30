import { describe, expect, it } from 'vitest';
import {
  BACK_TO_START_LABEL,
  CALL_OVER_CARD,
  DIAGNOSTICS_LABEL,
  DIAGNOSTICS_INFO,
  DIAGNOSTICS_LINK,
  DIAGNOSTICS_TERMS_LINK,
  LEFT_CALL_ENDED,
  LEFT_NOBODY,
  LEFT_TITLE,
  micDeviceLabel,
  micToggleLabel,
  LOBBY_JOIN_LABEL,
  LOBBY_NAME_LABEL,
  LOBBY_NAME_PLACEHOLDER,
  LOBBY_TITLE,
  REJOIN_LABEL,
  START_LABEL,
  START_LINE,
  START_TITLE,
  stillThere,
  whoIsHere,
} from './lobbyCopy';
import * as copy from './lobbyCopy';

describe('lobby copy (R91 CL9)', () => {
  it('pins the words the canvas fixes', () => {
    expect(LOBBY_TITLE).toBe('Ready to join?');
    expect(LOBBY_JOIN_LABEL).toBe('Join call');
    expect(LOBBY_NAME_LABEL).toBe('What should we call you?');
    expect(LOBBY_NAME_PLACEHOLDER).toBe('Guest');
    expect(LEFT_TITLE).toBe('You left the call');
    expect(REJOIN_LABEL).toBe('Rejoin');
    expect(BACK_TO_START_LABEL).toBe('Back to the start page');
    expect(CALL_OVER_CARD.title).toBe('This call has ended');
    expect(LEFT_CALL_ENDED).toBe('The call has ended.');
  });

  // R93 (docs/97 D2, OD3): the box and the start card, word for word.
  it('pins the diagnostics box and the start card', () => {
    expect(DIAGNOSTICS_LABEL).toBe('Send anonymous diagnostics');
    expect(DIAGNOSTICS_LINK).toBe('What is sent');
    expect(DIAGNOSTICS_INFO).toEqual([
      'How the call is running for you: picture and sound quality, lag, dropouts and errors, whether your mic and camera are on, and your browser and system.',
      'Never what you say or show, your name or your IP address.',
    ]);
    expect(DIAGNOSTICS_TERMS_LINK).toBe('Full terms of use');
    expect(START_TITLE).toBe('Start a call');
    expect(START_LINE).toBe('You get a link to share.');
    expect(START_LABEL).toBe('Start call');
  });

  it('never claims the call is private: the app cannot know before it joined (docs/95 D12)', () => {
    for (const v of Object.values(copy)) {
      const text = typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : '';
      expect(text).not.toMatch(/only people in this call/i);
      expect(text).not.toMatch(/private/i);
    }
  });

  it('names a microphone by its label, else its place', () => {
    expect(micDeviceLabel('USB Mic', 0)).toBe('USB Mic');
    expect(micDeviceLabel(' ', 1)).toBe('Microphone 2');
    expect(micToggleLabel(true)).toBe('Turn microphone off');
    expect(micToggleLabel(false)).toBe('Turn microphone on');
  });

  it.each([
    [0, [], 'Nobody is here yet.'],
    [1, ['Aino'], 'Aino is here'],
    [2, ['Aino', 'Kimmo'], 'Aino and Kimmo are here'],
    [3, ['Aino', 'Kimmo', 'Jussi'], 'Aino, Kimmo and Jussi are here'],
    [4, ['Aino', 'Kimmo', 'Jussi', 'Leena'], 'Aino, Kimmo and 2 others are here'],
    [30, ['Aino', 'Kimmo', 'Jussi'], 'Aino, Kimmo and 28 others are here'],
    // More people than names (the relay sends at most 24).
    [2, ['Aino'], 'Aino and 1 other are here'],
    [3, ['Aino'], 'Aino and 2 others are here'],
    [3, ['Aino', 'Kimmo'], 'Aino, Kimmo and 1 other are here'],
    [1, [], '1 person is here'],
    [5, [], '5 people are here'],
  ] satisfies [number, string[], string][])('who is here: %i people, names %j', (count, names, want) => {
    expect(whoIsHere({ count, names })).toBe(want);
  });

  it.each([
    [0, LEFT_NOBODY],
    [1, '1 person is still there'],
    [5, '5 people are still there'],
  ] satisfies [number, string][])('still there: %i', (count, want) => {
    expect(stillThere(count)).toBe(want);
  });
});

// R97 (docs/100 §5.1-§5.3; canvas boards 1, 3-6): word for word.
describe('Ask to join copy, outside the call (R97 AJ5, AJ6)', () => {
  it('pins the start card’s box', () => {
    expect(copy.START_ASK_LABEL).toBe('Ask before people join');
  });

  it('pins the lobby of a call that asks', () => {
    expect(copy.LOBBY_ASK_LINE).toBe('Someone in the call lets you in.');
    expect(copy.LOBBY_ASK_NAME_PLACEHOLDER).toBe('Needed to ask');
    expect(copy.LOBBY_ASK_LABEL).toBe('Ask to join');
    // Count only (OD5): the count line is whoIsHere's.
    expect(whoIsHere({ count: 3, names: [] })).toBe('3 people are here');
  });

  it('pins the waiting page', () => {
    expect(copy.KNOCK_WAITING_TITLE).toBe('Asking to be let in…');
    expect(copy.knockWaitingLine(3)).toBe('3 people are here. You join as soon as one of them lets you in.');
    expect(copy.KNOCK_SEEN_AS).toBe('They see you as');
    expect(copy.KNOCK_CANCEL_LABEL).toBe('Cancel');
    expect(copy.KNOCK_KEEP_OPEN).toBe('Keep this page open.');
    expect(copy.KNOCK_TAB_TITLE).toBe('Waiting · gawk');
  });

  it('pins the five outcome cards and the removed card', () => {
    expect(copy.KNOCK_DECLINED_CARD).toEqual({
      title: "You weren't let in",
      body: 'Someone in the call said no. You can ask once more in a moment.',
    });
    expect(copy.askAgainLabel(24)).toBe('Ask again · 0:24');
    expect(copy.askAgainLabel(90)).toBe('Ask again · 1:30');
    expect(copy.askAgainLabel(0)).toBe('Ask again');
    expect(copy.KNOCK_EXPIRED_CARD).toEqual({
      title: 'Nobody answered',
      body: 'Your request ended after 10 minutes. The people in the call may have stepped away.',
    });
    expect(copy.KNOCK_NOBODY_CARD).toEqual({
      title: 'Nobody is in the call yet',
      body: "Your request stays open. You're let in when someone arrives who can answer it.",
    });
    expect(CALL_OVER_CARD.title).toBe('This call has ended');
    expect(copy.KNOCK_REFUSED_TITLE).toBe("This call isn't taking requests from you");
    expect(copy.REMOVED_TITLE).toBe('You were removed from the call');
    expect(copy.removedBody(false)).toBe('The person who started it took you out. To come back, ask to join again.');
    expect(copy.removedBody(true)).toMatch(/To come back, ask to join again\.$/);
  });

  it('no card names who declined', () => {
    for (const card of [copy.KNOCK_DECLINED_CARD, copy.KNOCK_EXPIRED_CARD, copy.KNOCK_NOBODY_CARD]) {
      expect(card.body).not.toMatch(/\{|\$/);
    }
  });
});
