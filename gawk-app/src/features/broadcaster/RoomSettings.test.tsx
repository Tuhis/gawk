// @vitest-environment jsdom
// What the server says about a typed room code, before the stream is live.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { PeekView } from '../room/lobby/useRoomPeek';

const looked: (string | null)[] = [];
let answer: PeekView = { status: 'looking' };
vi.mock('../room/lobby/useRoomPeek', async (importActual) => ({
  ...(await importActual<typeof import('../room/lobby/useRoomPeek')>()),
  peekSupported: () => true,
  useRoomPeek: (code: string | null) => {
    if (looked.at(-1) !== code) looked.push(code);
    return code === null ? { status: 'unavailable' } : answer;
  },
}));

import { BroadcasterScreen } from './BroadcasterScreen';

const peek = { caps: 0, count: 2, names: ['Alice', 'Bob'] } as unknown as Extract<PeekView, { status: 'live' }>['peek'];

function type(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: text } });
}

beforeEach(() => {
  vi.useFakeTimers();
  looked.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  render(<BroadcasterScreen />);
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Join a friend’s room' }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the room a typed code names', () => {
  it('is looked up once the typing pauses, and says who is there', () => {
    answer = { status: 'live', peek };
    for (const t of ['AB2', 'AB2C', 'AB2CD', 'AB2CD3']) type(t);
    expect(screen.getByTestId('room-look').textContent).toBe('Looking for the room…');
    act(() => void vi.advanceTimersByTime(600));
    expect(screen.getByTestId('room-look').textContent).toBe('Found it. Alice and Bob are here.');
    expect(looked.filter((c) => c !== null)).toEqual(['AB2CD3']);
  });

  it('that is not found is said, and still chosen: an older server cannot tell', () => {
    answer = { status: 'unavailable' };
    type('AB2CD3');
    act(() => void vi.advanceTimersByTime(600));
    expect(screen.getByTestId('room-look').textContent).toContain('Can’t find this room right now');
    expect(screen.getByTestId('pending-room').textContent).toContain('AB2CD3');
  });
});
