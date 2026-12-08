// @vitest-environment jsdom
//
// The knock session against a scripted WebTransport (R97 AJ6, docs/100
// §5.3): the path and name it dials, that it never sends anything, each way
// a knock ends, the silent re-knock after a loss, and Cancel.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomKnockSession, type RoomKnockCallbacks } from './room-knock';
import {
  ROOM_KNOCK_ADMITTED,
  ROOM_KNOCK_DECLINED,
  ROOM_KNOCK_ENDED,
  ROOM_KNOCK_EXPIRED,
  ROOM_KNOCK_REFUSED,
  ROOM_KNOCK_WAITING,
  encodeRoomKnock,
  encodeRoomPeek,
  encodeRoomRecord,
  type RoomKnock,
} from './wire';

interface FakeWt {
  url: string;
  push(k: RoomKnock): void;
  pushRaw(bytes: Uint8Array): void;
  drop(): void;
  closeCalls: number;
  opened: number;
}

const fakes: FakeWt[] = [];
let refuseNext = 0;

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
      constructor(url: string) {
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
        this.fake = {
          url,
          closeCalls: 0,
          opened: 0,
          push: (k) => this.streamCtl.enqueue(encodeRoomRecord(encodeRoomKnock(k))),
          pushRaw: (bytes) => this.streamCtl.enqueue(bytes),
          drop: () => {
            try {
              this.streamCtl.error(new Error('Connection lost.'));
            } catch {
              // already over
            }
            this.rejectClosed(new Error('Connection lost.'));
          },
        };
        fakes.push(this.fake);
        if (refuseNext > 0) {
          refuseNext--;
          this.ready = Promise.reject(new Error('WebTransport connection rejected'));
          this.ready.catch(() => {});
          this.rejectClosed(new Error('rejected'));
        } else {
          this.ready = Promise.resolve();
        }
      }
      createBidirectionalStream() {
        this.fake.opened++;
        return Promise.reject(new Error('a knocker opened a stream'));
      }
      createUnidirectionalStream() {
        this.fake.opened++;
        return Promise.reject(new Error('a knocker opened a stream'));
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
  const cb = {
    onWaiting: vi.fn<(answerable: boolean) => void>(),
    onFinal: vi.fn<(k: RoomKnock) => void>(),
    onUnavailable: vi.fn<() => void>(),
    onLost: vi.fn<() => void>(),
  } satisfies RoomKnockCallbacks;
  return cb;
}

function knock(cb: RoomKnockCallbacks, nickname = 'Mikko') {
  const s = new RoomKnockSession({ serverUrl: 'https://relay.test:4433/', code: 'K7XQ2P', nickname }, cb);
  s.start();
  return s;
}

const PASS = Uint8Array.from({ length: 16 }, (_, i) => i + 1);

beforeEach(() => {
  fakes.length = 0;
  refuseNext = 0;
  installFakeWebTransport();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('RoomKnockSession', () => {
  it('dials /room/<code>/knock with the name, and sends nothing', async () => {
    const cb = makeCallbacks();
    knock(cb, 'Mikko Ä');
    await flush();
    expect(fakes).toHaveLength(1);
    const url = new URL(fakes[0].url);
    expect(url.pathname).toBe('/room/K7XQ2P/knock');
    expect(url.searchParams.get('name')).toBe('Mikko Ä');
    expect([...url.searchParams.keys()]).toEqual(['name']);
    fakes[0].push({ state: ROOM_KNOCK_WAITING, answerable: true });
    await flush();
    expect(fakes[0].opened).toBe(0);
  });

  it('reports each waiting record, with whether anyone inside can answer', async () => {
    const cb = makeCallbacks();
    knock(cb);
    await flush();
    fakes[0].push({ state: ROOM_KNOCK_WAITING, answerable: false });
    fakes[0].push({ state: ROOM_KNOCK_WAITING, answerable: true });
    await flush();
    expect(cb.onWaiting.mock.calls).toEqual([[false], [true]]);
    expect(cb.onFinal).not.toHaveBeenCalled();
  });

  it('an admitted record is final and carries the pass; the session closes', async () => {
    const cb = makeCallbacks();
    knock(cb);
    await flush();
    fakes[0].push({ state: ROOM_KNOCK_WAITING, answerable: true });
    fakes[0].push({ state: ROOM_KNOCK_ADMITTED, answerable: true, pass: PASS });
    await flush();
    expect(cb.onFinal).toHaveBeenCalledTimes(1);
    const k = cb.onFinal.mock.calls[0][0];
    expect(k.state).toBe(ROOM_KNOCK_ADMITTED);
    expect(Array.from(k.pass!)).toEqual(Array.from(PASS));
    expect(fakes[0].closeCalls).toBe(1);
  });

  it.each([
    ['declined', { state: ROOM_KNOCK_DECLINED, answerable: true, retryAfter: 30 }],
    ['declined for good', { state: ROOM_KNOCK_DECLINED, answerable: true, retryAfter: 0 }],
    ['expired', { state: ROOM_KNOCK_EXPIRED, answerable: false }],
    ['ended', { state: ROOM_KNOCK_ENDED, answerable: false }],
    ['refused', { state: ROOM_KNOCK_REFUSED, answerable: false }],
  ] satisfies [string, RoomKnock][])('%s is final', async (_name, rec) => {
    const cb = makeCallbacks();
    knock(cb);
    await flush();
    fakes[0].push(rec);
    fakes[0].drop();
    await flush();
    expect(cb.onFinal).toHaveBeenCalledTimes(1);
    expect(cb.onFinal.mock.calls[0][0]).toEqual(rec);
    expect(cb.onLost).not.toHaveBeenCalled();
    expect(fakes).toHaveLength(1); // no re-knock after an answer
  });

  it('ignores record types it does not know', async () => {
    const cb = makeCallbacks();
    knock(cb);
    await flush();
    fakes[0].pushRaw(encodeRoomRecord(encodeRoomPeek({ ended: false, caps: 0, count: 1, names: [] })));
    fakes[0].push({ state: ROOM_KNOCK_WAITING, answerable: true });
    await flush();
    expect(cb.onWaiting).toHaveBeenCalledWith(true);
  });

  it('a first dial refused before the upgrade is unavailable', async () => {
    refuseNext = 1;
    const cb = makeCallbacks();
    knock(cb);
    await flush();
    expect(cb.onUnavailable).toHaveBeenCalledTimes(1);
    expect(cb.onLost).not.toHaveBeenCalled();
  });

  it('a knock lost without an answer (a 4002 drain) knocks again once, silently', async () => {
    const cb = makeCallbacks();
    knock(cb);
    await flush();
    fakes[0].push({ state: ROOM_KNOCK_WAITING, answerable: true });
    await flush();
    fakes[0].drop();
    await flush();
    expect(fakes).toHaveLength(2);
    expect(new URL(fakes[1].url).searchParams.get('name')).toBe('Mikko');
    expect(cb.onLost).not.toHaveBeenCalled();
    expect(cb.onUnavailable).not.toHaveBeenCalled();
    expect(cb.onFinal).not.toHaveBeenCalled();
    fakes[1].push({ state: ROOM_KNOCK_ADMITTED, answerable: true, pass: PASS });
    await flush();
    expect(cb.onFinal).toHaveBeenCalledTimes(1);
  });

  it('a second loss in a row is lost', async () => {
    const cb = makeCallbacks();
    knock(cb);
    await flush();
    fakes[0].drop();
    await flush();
    expect(fakes).toHaveLength(2);
    fakes[1].drop();
    await flush();
    expect(fakes).toHaveLength(2);
    expect(cb.onLost).toHaveBeenCalledTimes(1);
  });

  it('a re-knock refused before the upgrade is lost, not unavailable', async () => {
    const cb = makeCallbacks();
    knock(cb);
    await flush();
    refuseNext = 1;
    fakes[0].drop();
    await flush();
    expect(cb.onLost).toHaveBeenCalledTimes(1);
    expect(cb.onUnavailable).not.toHaveBeenCalled();
  });

  it('stop is Cancel: it closes the session and reports nothing more', async () => {
    const cb = makeCallbacks();
    const s = knock(cb);
    await flush();
    s.stop();
    expect(fakes[0].closeCalls).toBe(1);
    await flush();
    expect(cb.onFinal).not.toHaveBeenCalled();
    expect(fakes).toHaveLength(1);
  });
});
