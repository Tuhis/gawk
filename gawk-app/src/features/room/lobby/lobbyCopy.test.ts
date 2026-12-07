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
  LOBBY_DEVICES_HINT,
  LOBBY_JOIN_LABEL,
  LOBBY_LISTENING_NOTICE,
  LOBBY_MIC_ON_NOTICE,
  LOBBY_NAME_HINT,
  LOBBY_NAME_LABEL,
  LOBBY_TITLE,
  REJOIN_LABEL,
  START_LABEL,
  START_LINE,
  START_NAME_HINT,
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
    expect(LOBBY_LISTENING_NOTICE).toBe('You hear the call straight away. The others see you as listening until you unmute.');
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
    expect(START_LINE).toBe('You get a link to send. The call stays open while someone is in it.');
    expect(START_LABEL).toBe('Start call');
    expect(START_NAME_HINT).toMatch(/Leave it empty to start as a guest\.$/);
    // The same sentence as the lobby's, up to its ending.
    expect(START_NAME_HINT.replace('start as a guest', 'join as a guest')).toBe(LOBBY_NAME_HINT);
  });

  it('never claims the call is private: the app cannot know before it joined (docs/95 D12)', () => {
    for (const v of Object.values(copy)) {
      const text = typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : '';
      expect(text).not.toMatch(/only people in this call/i);
      expect(text).not.toMatch(/private/i);
    }
  });

  it('says the microphone and camera are off, and who asks for them', () => {
    expect(LOBBY_DEVICES_HINT).toMatch(/off until you turn them on/);
    expect(LOBBY_DEVICES_HINT).toMatch(/Your browser asks the first time/);
    expect(LOBBY_MIC_ON_NOTICE).toMatch(/your microphone is on/);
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
