// @vitest-environment jsdom
//
// The peek session against a scripted WebTransport (R91 CL9, docs/95 §5.9):
// the path it dials, that it never sends anything, what each way of ending
// means to the caller, and when it looks again.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PEEK_FIRST_RECORD_TIMEOUT_MS, PEEK_REDIAL_DELAYS_MS, RoomPeekSession, type RoomPeekCallbacks } from './room-peek';
import { DIAL_ATTEMPT_TIMEOUT_MS } from './connection';
import { ROOM_CAP_CAMERA, ROOM_CAP_VOICE, encodeRoomPeek, encodeRoomRecord, type RoomPeek } from './wire';

interface FakeWt {
  url: string;
  init: WebTransportOptions | undefined;
  // The relay's stream: one record, raw bytes, its end, the session's end.
  push(peek: RoomPeek): void;
  pushRaw(bytes: Uint8Array): void;
  drop(): void;
  closeCalls: number;
  // Streams this side opened: a peeker must open none.
  opened: number;
}

const fakes: FakeWt[] = [];
let refuseNext = false;
let hangNext = false;

function installFakeWebTransport() {
  vi.stubGlobal(
    'WebTransport',
    class {
      ready: Promise<void>;
      closed: Promise<unknown>;
      incomingUnidirectionalStreams: ReadableStream<ReadableStream<Uint8Array>>;
      private fake: FakeWt;
      private streamCtl!: ReadableStreamDefaultController<Uint8Array>;
      private rejectClosed!: (e: unknown) => void;
      constructor(url: string, init?: WebTransportOptions) {
        this.closed = new Promise((_res, rej) => {
          this.rejectClosed = rej;
        });
        const stream = new ReadableStream<Uint8Array>({
          start: (c) => {
            this.streamCtl = c;
          },
        });
        this.incomingUnidirectionalStreams = new ReadableStream<ReadableStream<Uint8Array>>({
          start: (c) => c.enqueue(stream),
        });
        const drop = () => {
          try {
            this.streamCtl.error(new Error('Connection lost.'));
          } catch {
            // already over
          }
          this.rejectClosed(new Error('Connection lost.'));
        };
        this.fake = {
          url,
          init,
          closeCalls: 0,
          opened: 0,
          push: (peek) => this.streamCtl.enqueue(encodeRoomRecord(encodeRoomPeek(peek))),
          pushRaw: (bytes) => this.streamCtl.enqueue(bytes),
          drop,
        };
        fakes.push(this.fake);
        if (hangNext) {
          hangNext = false;
          this.ready = new Promise<void>(() => {});
        } else if (refuseNext) {
          refuseNext = false;
          this.ready = Promise.reject(new Error('WebTransport connection rejected'));
          this.ready.catch(() => {});
          this.rejectClosed(new Error('rejected'));
        } else {
          this.ready = Promise.resolve();
        }
      }
      createBidirectionalStream() {
        this.fake.opened++;
        return Promise.reject(new Error('a peeker opened a stream'));
      }
      createUnidirectionalStream() {
        this.fake.opened++;
        return Promise.reject(new Error('a peeker opened a stream'));
      }
      close() {
        this.fake.closeCalls++;
        try {
          this.streamCtl.close();
        } catch {
          // already over
        }
      }
    },
  );
}

const flush = () => vi.advanceTimersByTimeAsync(0);

function makeCallbacks() {
  const peeks: RoomPeek[] = [];
  const cb = {
    onPeek: (p: RoomPeek) => {
      peeks.push(p);
    },
    onEnded: vi.fn<() => void>(),
    onUnavailable: vi.fn<() => void>(),
  } satisfies RoomPeekCallbacks;
  return { cb, peeks };
}

const CALL: RoomPeek = { ended: false, caps: ROOM_CAP_CAMERA | ROOM_CAP_VOICE, count: 2, names: ['Aino', 'Kimmo'] };

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  fakes.length = 0;
  refuseNext = false;
  hangNext = false;
  installFakeWebTransport();
  vi.useFakeTimers();
  setHidden(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('RoomPeekSession', () => {
  it('dials /room/<code>/peek with nothing in the query, and sends nothing', async () => {
    const { cb, peeks } = makeCallbacks();
    const s = new RoomPeekSession({ serverUrl: 'https://relay.test:4433/', certHashHex: 'ab'.repeat(32), code: 'Tuhis Room' }, cb);
    s.start();
    await flush();
    expect(fakes).toHaveLength(1);
    expect(fakes[0].url).toBe('https://relay.test:4433/room/Tuhis%20Room/peek');
    expect(fakes[0].init?.serverCertificateHashes).toHaveLength(1);
    fakes[0].push(CALL);
    await flush();
    expect(peeks).toEqual([CALL]);
    fakes[0].push({ ...CALL, count: 3, names: ['Aino', 'Kimmo', 'Jussi'] });
    await flush();
    expect(peeks).toHaveLength(2);
    expect(peeks[1].names).toEqual(['Aino', 'Kimmo', 'Jussi']);
    expect(fakes[0].opened).toBe(0);
    expect(cb.onEnded).not.toHaveBeenCalled();
    expect(cb.onUnavailable).not.toHaveBeenCalled();
    s.stop();
    expect(fakes[0].closeCalls).toBe(1);
  });

  it('reads records split across chunks', async () => {
    const { cb, peeks } = makeCallbacks();
    new RoomPeekSession({ serverUrl: 'https://relay.test', code: 'AB2CD3' }, cb).start();
    await flush();
    const rec = encodeRoomRecord(encodeRoomPeek(CALL));
    fakes[0].pushRaw(rec.slice(0, 5));
    await flush();
    expect(peeks).toHaveLength(0);
    fakes[0].pushRaw(rec.slice(5));
    await flush();
    expect(peeks).toEqual([CALL]);
  });

  it('a refused first dial is "no peek": one attempt, no retry (an older relay answers 404)', async () => {
    refuseNext = true;
    const { cb, peeks } = makeCallbacks();
    new RoomPeekSession({ serverUrl: 'https://relay.test', code: 'AB2CD3' }, cb).start();
    await flush();
    expect(cb.onUnavailable).toHaveBeenCalledTimes(1);
    expect(cb.onEnded).not.toHaveBeenCalled();
    expect(peeks).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fakes).toHaveLength(1);
  });

  it('a first dial that is never answered gives up after one attempt', async () => {
    hangNext = true;
    const { cb } = makeCallbacks();
    new RoomPeekSession({ serverUrl: 'https://relay.test', code: 'AB2CD3' }, cb).start();
    await vi.advanceTimersByTimeAsync(DIAL_ATTEMPT_TIMEOUT_MS - 1);
    expect(cb.onUnavailable).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(cb.onUnavailable).toHaveBeenCalledTimes(1);
    expect(fakes).toHaveLength(1);
  });

  it('a session that connects and says nothing is "no peek"', async () => {
    const { cb } = makeCallbacks();
    new RoomPeekSession({ serverUrl: 'https://relay.test', code: 'AB2CD3' }, cb).start();
    await flush();
    await vi.advanceTimersByTimeAsync(PEEK_FIRST_RECORD_TIMEOUT_MS + 1);
    expect(cb.onUnavailable).toHaveBeenCalledTimes(1);
    expect(fakes[0].closeCalls).toBe(1);
    expect(fakes).toHaveLength(1);
  });

  it('a session that drops before its first record is "no peek"', async () => {
    const { cb } = makeCallbacks();
    new RoomPeekSession({ serverUrl: 'https://relay.test', code: 'AB2CD3' }, cb).start();
    await flush();
    fakes[0].drop();
    await flush();
    expect(cb.onUnavailable).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fakes).toHaveLength(1);
  });

  it('the ended record ends it, whatever the close that follows says', async () => {
    const { cb, peeks } = makeCallbacks();
    new RoomPeekSession({ serverUrl: 'https://relay.test', code: 'AB2CD3' }, cb).start();
    await flush();
    fakes[0].push(CALL);
    fakes[0].push({ ended: true, caps: 0, count: 0, names: [] });
    await flush();
    // Chrome's view of the 4007 that follows: a plain loss.
    fakes[0].drop();
    await flush();
    expect(peeks).toEqual([CALL]);
    expect(cb.onEnded).toHaveBeenCalledTimes(1);
    expect(cb.onUnavailable).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fakes).toHaveLength(1);
  });

  it('looks again after a loss, and carries on from the new session', async () => {
    const { cb, peeks } = makeCallbacks();
    new RoomPeekSession({ serverUrl: 'https://relay.test', code: 'AB2CD3' }, cb).start();
    await flush();
    fakes[0].push(CALL);
    await flush();
    fakes[0].drop();
    await flush();
    expect(fakes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(PEEK_REDIAL_DELAYS_MS[0]);
    expect(fakes).toHaveLength(2);
    fakes[1].push({ ...CALL, count: 1, names: ['Aino'] });
    await flush();
    expect(peeks).toHaveLength(2);
    expect(cb.onUnavailable).not.toHaveBeenCalled();
    // The count of failed looks starts over after a record.
    fakes[1].drop();
    await flush();
    await vi.advanceTimersByTimeAsync(PEEK_REDIAL_DELAYS_MS[0]);
    expect(fakes).toHaveLength(3);
  });

  it('gives up after the last wait when no look gets a record', async () => {
    const { cb } = makeCallbacks();
    new RoomPeekSession({ serverUrl: 'https://relay.test', code: 'AB2CD3' }, cb).start();
    await flush();
    fakes[0].push(CALL);
    await flush();
    fakes[0].drop();
    await flush();
    for (const delay of PEEK_REDIAL_DELAYS_MS) {
      refuseNext = true;
      expect(cb.onUnavailable).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(delay);
      await flush();
    }
    expect(fakes).toHaveLength(1 + PEEK_REDIAL_DELAYS_MS.length);
    expect(cb.onUnavailable).toHaveBeenCalledTimes(1);
    expect(cb.onEnded).not.toHaveBeenCalled();
  });

  it('does not look again while the page is hidden, and does when it is shown', async () => {
    const { cb, peeks } = makeCallbacks();
    new RoomPeekSession({ serverUrl: 'https://relay.test', code: 'AB2CD3' }, cb).start();
    await flush();
    fakes[0].push(CALL);
    await flush();
    setHidden(true);
    fakes[0].drop();
    await flush();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fakes).toHaveLength(1);
    expect(cb.onUnavailable).not.toHaveBeenCalled();
    setHidden(false);
    await flush();
    expect(fakes).toHaveLength(2);
    fakes[1].push(CALL);
    await flush();
    expect(peeks).toHaveLength(2);
  });

  it('a malformed record ends the look; it is not shown', async () => {
    const { cb, peeks } = makeCallbacks();
    new RoomPeekSession({ serverUrl: 'https://relay.test', code: 'AB2CD3' }, cb).start();
    await flush();
    // A RoomPeek with a reserved capability bit.
    fakes[0].pushRaw(encodeRoomRecord(new Uint8Array([0x01, 0x20, 0x00, 0x08, 0x00, 0x00, 0x00])));
    await flush();
    expect(peeks).toHaveLength(0);
    expect(cb.onUnavailable).toHaveBeenCalledTimes(1);
    expect(fakes[0].closeCalls).toBe(1);
  });

  it('ignores a record type it does not know', async () => {
    const { cb, peeks } = makeCallbacks();
    new RoomPeekSession({ serverUrl: 'https://relay.test', code: 'AB2CD3' }, cb).start();
    await flush();
    fakes[0].pushRaw(encodeRoomRecord(new Uint8Array([0x01, 0x7e, 0xaa])));
    fakes[0].push(CALL);
    await flush();
    expect(peeks).toEqual([CALL]);
  });

  it('stop() during the dial closes the session that then opens, and reports nothing', async () => {
    const { cb, peeks } = makeCallbacks();
    const s = new RoomPeekSession({ serverUrl: 'https://relay.test', code: 'AB2CD3' }, cb);
    s.start();
    s.stop();
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(peeks).toHaveLength(0);
    expect(cb.onUnavailable).not.toHaveBeenCalled();
    expect(cb.onEnded).not.toHaveBeenCalled();
    s.stop();
  });

  it('stop() after a loss cancels the look that was waiting', async () => {
    const { cb } = makeCallbacks();
    const s = new RoomPeekSession({ serverUrl: 'https://relay.test', code: 'AB2CD3' }, cb);
    s.start();
    await flush();
    fakes[0].push(CALL);
    await flush();
    fakes[0].drop();
    await flush();
    s.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fakes).toHaveLength(1);
    expect(cb.onUnavailable).not.toHaveBeenCalled();
  });
});
