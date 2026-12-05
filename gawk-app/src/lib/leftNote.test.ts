// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LEFT_NOTE_TTL_MS, noteLeft, peekLeftNote } from './leftNote';

afterEach(() => {
  sessionStorage.clear();
  vi.useRealTimers();
});

// Review round 1 on #924 (finding 6): a note written on the way out of a
// room that never reached the landing page must not surface on a later visit.
describe('the leave note', () => {
  it('is offered right after the Leave', () => {
    noteLeft({ kind: 'room', code: 'AB2CD3', href: '#/room/AB2CD3' });
    expect(peekLeftNote()?.code).toBe('AB2CD3');
  });

  it('is ignored once it is stale', () => {
    vi.useFakeTimers();
    noteLeft({ kind: 'room', code: 'AB2CD3', href: '#/room/AB2CD3' });
    vi.advanceTimersByTime(LEFT_NOTE_TTL_MS + 1);
    expect(peekLeftNote()).toBeNull();
  });
});
