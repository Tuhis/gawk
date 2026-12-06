import { describe, expect, it } from 'vitest';
import {
  BACK_TO_START_LABEL,
  CALL_OVER_CARD,
  LEFT_CALL_ENDED,
  LEFT_NOBODY,
  LEFT_TITLE,
  LOBBY_DEVICES_HINT,
  LOBBY_JOIN_LABEL,
  LOBBY_LISTENING_NOTICE,
  LOBBY_MIC_ON_NOTICE,
  LOBBY_NAME_LABEL,
  LOBBY_TITLE,
  REJOIN_LABEL,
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
