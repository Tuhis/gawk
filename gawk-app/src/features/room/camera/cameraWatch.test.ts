// The room's view ticket against a fake room session (R89 CM4, docs/93 D22):
// one ticket for every face, renewed while any is mounted, dropped on a new
// control connection.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROOM_CAP_CAMERA, ROOM_CAP_VOICE, ROOM_REJECT_UNAVAILABLE, ROOM_REJECT_UNSUPPORTED } from '../../../transport/wire';
import type { CameraRoomInfo } from './cameraController';
import { CameraViewError, CameraWatch, VIEW_TICKET_TIMEOUT_MS } from './cameraWatch';

const TTL = 60_000;

function rig() {
  const r = {
    room: { status: 'joined', capable: true, caps: ROOM_CAP_CAMERA, states: 1, connection: 1, yourId: 7, ownCameraId: null } as CameraRoomInfo,
    watches: 0,
    connected: true,
    watch: null as unknown as CameraWatch,
  };
  r.watch = new CameraWatch({
    sendWatch: () => {
      if (!r.connected) return false;
      r.watches++;
      return true;
    },
    room: () => r.room,
    now: () => Date.now(),
  });
  return r;
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const kind = (p: Promise<unknown>) => p.then(() => 'resolved', (e: unknown) => (e as CameraViewError).kind);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('CameraWatch', () => {
  it('asks the room once and gives every face the same ticket', async () => {
    const r = rig();
    const a = r.watch.ticket();
    const b = r.watch.ticket();
    expect(r.watches).toBe(1);
    r.watch.onViewTicket(TTL, new Uint8Array([0xab, 0x01]));
    expect(await a).toBe('ab01');
    expect(await b).toBe('ab01');
    expect(await r.watch.ticket()).toBe('ab01');
    expect(r.watches).toBe(1);
  });

  it('renews before the ticket runs out while a face is mounted, and stops when none is', async () => {
    const r = rig();
    const release = r.watch.retain();
    const first = r.watch.ticket();
    r.watch.onViewTicket(TTL, new Uint8Array([1]));
    await first;
    await vi.advanceTimersByTimeAsync(TTL / 2);
    expect(r.watches).toBe(2); // renewed at half its life
    r.watch.onViewTicket(TTL, new Uint8Array([2]));
    expect(await r.watch.ticket()).toBe('02');
    release();
    await vi.advanceTimersByTimeAsync(TTL * 3);
    expect(r.watches).toBe(2); // nobody is watching: nothing is asked for
  });

  it('a face mounting after the ticket expired gets a fresh one first', async () => {
    const r = rig();
    const first = r.watch.ticket();
    r.watch.onViewTicket(TTL, new Uint8Array([1]));
    await first;
    await vi.advanceTimersByTimeAsync(TTL + 1);
    let got: string | null = null;
    const release = r.watch.retain();
    void r.watch.ticket().then((t) => (got = t));
    await flush();
    expect(got).toBeNull(); // the expired ticket is not handed out
    expect(r.watches).toBe(2);
    r.watch.onViewTicket(TTL, new Uint8Array([2]));
    await flush();
    expect(got).toBe('02');
    release();
  });

  it('does not hand out a ticket in its last seconds', async () => {
    const r = rig();
    const first = r.watch.ticket();
    r.watch.onViewTicket(TTL, new Uint8Array([1]));
    await first;
    await vi.advanceTimersByTimeAsync(TTL - 1_000);
    void r.watch.ticket();
    expect(r.watches).toBe(2);
  });

  it('after a control reconnect it drops the ticket, tells the faces, and asks for a new one', async () => {
    const r = rig();
    const release = r.watch.retain();
    const resets: number[] = [];
    r.watch.onReset(() => resets.push(r.watches));
    const first = r.watch.ticket();
    r.watch.onViewTicket(TTL, new Uint8Array([1]));
    await first;
    r.watch.onRoomChange();
    expect(resets).toEqual([]); // the same participant: nothing changes

    r.connected = false;
    r.room = { ...r.room, status: 'waiting' };
    r.watch.onRoomChange();
    r.connected = true;
    r.room = { ...r.room, status: 'joined', states: 2, connection: 2, yourId: 12 };
    r.watch.onRoomChange();
    expect(resets).toHaveLength(1);
    expect(r.watches).toBe(2);
    // The old ticket is gone: a face that dials now waits for the new one.
    let got: string | null = null;
    void r.watch.ticket().then((t) => (got = t));
    await flush();
    expect(got).toBeNull();
    r.watch.onViewTicket(TTL, new Uint8Array([9]));
    await flush();
    expect(got).toBe('09');
    release();
  });

  // docs/93 D25, §5.2 step 0: a static room's cameras toggled off and on
  // again. Tickets from before are refused on the home pod.
  it('a RoomState that changes the capability bits drops the ticket, tells the faces, and a fresh one is fetched before any dial', async () => {
    const r = rig();
    const release = r.watch.retain();
    let resets = 0;
    r.watch.onReset(() => resets++);
    const first = r.watch.ticket();
    r.watch.onViewTicket(TTL, new Uint8Array([1]));
    expect(await first).toBe('01');

    // Off: the ticket goes, and nothing is asked for.
    r.room = { ...r.room, capable: false, caps: 0, states: 2 };
    r.watch.onRoomChange();
    expect(r.watches).toBe(1);
    // On again, same connection, same participant.
    r.room = { ...r.room, capable: true, caps: ROOM_CAP_CAMERA, states: 3 };
    r.watch.onRoomChange();
    expect(resets).toBe(1);
    expect(r.watches).toBe(2); // a face is mounted: asked for at once
    let got: string | null = null;
    void r.watch.ticket().then((t) => (got = t));
    await flush();
    expect(got).toBeNull(); // never the old ticket
    r.watch.onViewTicket(TTL, new Uint8Array([2]));
    await flush();
    expect(got).toBe('02');

    // Any other bit changing does the same (the voice setting of the room).
    r.room = { ...r.room, caps: ROOM_CAP_CAMERA | ROOM_CAP_VOICE, states: 4 };
    r.watch.onRoomChange();
    expect(resets).toBe(2);
    expect(r.watches).toBe(3);
    release();
  });

  it('a resync RoomState for the same participant drops the ticket and fetches another, without closing the faces', async () => {
    const r = rig();
    const release = r.watch.retain();
    let resets = 0;
    r.watch.onReset(() => resets++);
    const first = r.watch.ticket();
    r.watch.onViewTicket(TTL, new Uint8Array([1]));
    await first;
    // A roster or participant change is not a RoomState: nothing happens.
    r.watch.onRoomChange();
    expect(r.watches).toBe(1);
    // A new home that kept the participant ID: its epoch is not the ticket's.
    r.room = { ...r.room, states: 2 };
    r.watch.onRoomChange();
    expect(resets).toBe(0);
    expect(r.watches).toBe(2);
    let got: string | null = null;
    void r.watch.ticket().then((t) => (got = t));
    await flush();
    expect(got).toBeNull();
    r.watch.onViewTicket(TTL, new Uint8Array([3]));
    await flush();
    expect(got).toBe('03');
    release();

    // With no face mounted nothing is asked for until one needs it.
    const idle = rig();
    idle.watch.onRoomChange();
    const t = idle.watch.ticket();
    idle.watch.onViewTicket(TTL, new Uint8Array([1]));
    await t;
    idle.room = { ...idle.room, states: 2 };
    idle.watch.onRoomChange();
    expect(idle.watches).toBe(1);
    void idle.watch.ticket();
    expect(idle.watches).toBe(2);
  });

  it('a request made while the room session is down is sent when it is back', async () => {
    const r = rig();
    r.connected = false;
    r.room = { ...r.room, status: 'waiting' };
    const t = r.watch.ticket();
    expect(r.watches).toBe(0);
    r.connected = true;
    r.room = { ...r.room, status: 'joined' };
    r.watch.onRoomChange();
    expect(r.watches).toBe(1);
    r.watch.onViewTicket(TTL, new Uint8Array([3]));
    expect(await t).toBe('03');
  });

  it('refresh drops a refused ticket and asks for another, once per stale ticket', async () => {
    const r = rig();
    const first = r.watch.ticket();
    r.watch.onViewTicket(TTL, new Uint8Array([1]));
    await first;
    const a = r.watch.refresh('01');
    const b = r.watch.refresh('01'); // a second face refused with the same ticket
    expect(r.watches).toBe(2);
    r.watch.onViewTicket(TTL, new Uint8Array([2]));
    expect(await a).toBe('02');
    expect(await b).toBe('02');
    // A face still holding the old one gets the current ticket, no new ask.
    expect(await r.watch.refresh('01')).toBe('02');
    expect(r.watches).toBe(2);
  });

  it('types its failures: rejected, unanswered, no cameras, room gone', async () => {
    const r = rig();
    const rejected = kind(r.watch.ticket());
    r.watch.onRejected(ROOM_REJECT_UNAVAILABLE);
    expect(await rejected).toBe('unavailable');

    const unsupported = kind(r.watch.ticket());
    r.watch.onRejected(ROOM_REJECT_UNSUPPORTED);
    expect(await unsupported).toBe('unsupported');

    const unanswered = kind(r.watch.ticket());
    await vi.advanceTimersByTimeAsync(VIEW_TICKET_TIMEOUT_MS);
    expect(await unanswered).toBe('unavailable');

    r.room = { ...r.room, capable: false, caps: 0, states: r.room.states + 1 };
    expect(await kind(r.watch.ticket())).toBe('unsupported');

    r.room = { ...r.room, capable: true };
    const waiting = kind(r.watch.ticket());
    r.room = { ...r.room, status: 'gone' };
    r.watch.onRoomChange();
    expect(await waiting).toBe('gone');
  });

  it('a RoomState that drops the capability drops the ticket', async () => {
    const r = rig();
    const first = r.watch.ticket();
    r.watch.onViewTicket(TTL, new Uint8Array([1]));
    await first;
    r.room = { ...r.room, capable: false, caps: 0, states: r.room.states + 1 };
    r.watch.onRoomChange();
    r.room = { ...r.room, capable: true };
    r.watch.onRoomChange();
    void r.watch.ticket();
    expect(r.watches).toBe(2);
  });

  it('close forgets the ticket, fails the waiters and leaves no timer', async () => {
    const r = rig();
    const release = r.watch.retain();
    const first = r.watch.ticket();
    r.watch.onViewTicket(TTL, new Uint8Array([1]));
    await first;
    const waiting = kind(r.watch.refresh('01'));
    r.watch.close();
    expect(await waiting).toBe('gone');
    expect(vi.getTimerCount()).toBe(0);
    release();
  });
});
