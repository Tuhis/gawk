import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FrameFork } from './frame-fork';

interface Fake {
  id: number;
  closed: boolean;
}
const open = new Set<Fake>();
function frame(id: number): VideoFrame {
  return {
    clone() {
      const c = {
        clone: () => (frame(id) as unknown as { clone(): Fake }).clone(),
        id,
        closed: false,
        close() {
          c.closed = true;
          open.delete(c);
        },
      };
      open.add(c);
      return c;
    },
  } as unknown as VideoFrame;
}

beforeEach(() => {
  vi.useFakeTimers();
  open.clear();
});
afterEach(() => vi.useRealTimers());

function setup() {
  const posted: Fake[] = [];
  const fork = new FrameFork((f) => posted.push(f as unknown as Fake), () => Date.now());
  return { fork, posted, ids: () => posted.map((f) => f.id) };
}

describe('FrameFork', () => {
  it('posts nothing until asked, holding only the newest frame', () => {
    const { fork, posted } = setup();
    fork.offer(frame(1));
    fork.offer(frame(2));
    expect(posted).toHaveLength(0);
    expect(open.size).toBe(1);
  });

  it('a screen already still when asked, or asked again, gives its last frame', () => {
    const { fork, ids } = setup();
    fork.offer(frame(1));
    fork.setRate(10);
    expect(ids()).toEqual([1]);
    fork.setRate(0);
    vi.advanceTimersByTime(1000);
    fork.setRate(10);
    expect(ids()).toEqual([1, 1]);
    // A change of rate alone sends nothing again.
    fork.setRate(30);
    vi.advanceTimersByTime(1000);
    expect(ids()).toEqual([1, 1]);
  });

  it('gives up for good when frames cannot be handed over', () => {
    const post = vi.fn(() => {
      throw new Error('DataCloneError');
    });
    const fork = new FrameFork(post, () => Date.now());
    fork.setRate(10);
    fork.offer(frame(1));
    fork.offer(frame(2));
    fork.setRate(30);
    expect(post).toHaveBeenCalledTimes(1);
    expect(open.size).toBe(0);
  });

  it('keeps to the rate, and still delivers the newest frame of a screen that went still', () => {
    const { fork, ids } = setup();
    fork.setRate(10);
    fork.offer(frame(1));
    fork.offer(frame(2));
    fork.offer(frame(3));
    expect(ids()).toEqual([1]);
    vi.advanceTimersByTime(100);
    expect(ids()).toEqual([1, 3]);
    expect(open.size).toBe(3); // the two posted and the held one
  });

  it('holds at two untaken frames, then sends the newest', () => {
    const { fork, ids } = setup();
    fork.setRate(10);
    for (let i = 1; i <= 5; i++) {
      fork.offer(frame(i));
      vi.advanceTimersByTime(100);
    }
    expect(ids()).toEqual([1, 2]);
    fork.taken();
    expect(ids()).toEqual([1, 2, 5]);
  });

  it('stopping cancels the frame that was waiting', () => {
    const { fork, posted } = setup();
    fork.setRate(10);
    fork.offer(frame(1));
    fork.offer(frame(2));
    fork.setRate(0);
    vi.advanceTimersByTime(1000);
    expect(posted).toHaveLength(1);
  });
});
