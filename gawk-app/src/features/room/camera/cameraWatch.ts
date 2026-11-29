// The room's camera view ticket (R89, docs/93 D22, §5.4). Watching a camera
// needs a ticket from the room: CameraWatch on the control session is
// answered with one short-lived, room-scoped ticket that opens
// `/subscribe/<id>?camera=<ticket>` for every camera of the room.
//
// One ticket serves every face, so this keeps exactly one: asked for when a
// face first needs it, renewed before it runs out while any face is mounted,
// and left to expire when none is. A face that mounts after it expired waits
// for a fresh one. A reconnected control session is a new participant whose
// old ticket the relay may refuse (and whose camera sessions it closed), so
// on a new connection the ticket is dropped and every face is told to dial
// again, which makes it wait for the new ticket first. The same happens when
// a RoomState changes the room's capability bits: a static room's cameras
// toggled off and on again leave every older ticket refused on the home pod
// (docs/93 D25, §5.2 step 0). Any other new RoomState (a resync: the room may
// have a new home, whose epoch the ticket does not carry) drops the ticket
// and fetches another, but leaves the open sessions alone.
//
// DOM-free, like cameraController.ts: the room session is behind deps.

import { log } from '../../../lib/logger';
import { bytesToHex } from '../../../transport/connection';
import { ROOM_REJECT_UNSUPPORTED } from '../../../transport/wire';
import type { CameraRoomInfo } from './cameraController';

// Why no ticket could be had.
// - 'unsupported': the room has no cameras (any more).
// - 'unavailable': the relay refused for now, or did not answer.
// - 'gone': the room session ended.
export type CameraViewFailure = 'unsupported' | 'unavailable' | 'gone';

export class CameraViewError extends Error {
  readonly kind: CameraViewFailure;
  constructor(kind: CameraViewFailure) {
    super(`no camera view ticket: ${kind}`);
    this.name = 'CameraViewError';
    this.kind = kind;
  }
}

// What a face player needs from the ticket keeper; faked in its tests.
export interface CameraWatchLike {
  // A ticket (lowercase hex) that is valid now, asking the room for one when
  // there is none. Rejects with a CameraViewError.
  ticket(): Promise<string>;
  // The relay refused a subscribe made with `stale`: drop it, if it is still
  // the current one, and get another.
  refresh(stale: string): Promise<string>;
  // A face is mounted; the returned function unmounts it. While any is, the
  // ticket is renewed before it runs out.
  retain(): () => void;
  // Fires when the ticket was dropped for a new connection or a change of
  // the room's capabilities: close the session and dial again (ticket()
  // first).
  onReset(fn: () => void): () => void;
}

export interface CameraWatchDeps {
  // CameraWatch on the room session; false when no joined session could
  // carry it.
  sendWatch: () => boolean;
  room: () => CameraRoomInfo;
  now: () => number;
}

// A CameraWatch nobody answered.
export const VIEW_TICKET_TIMEOUT_MS = 10_000;
// A ticket is renewed at half its life, and not handed out any more in its
// last moments (this much, or a quarter of its life if that is shorter): a
// dial started then could reach the relay after the expiry.
export const VIEW_TICKET_RENEW_SHARE = 0.5;
export const VIEW_TICKET_MARGIN_MS = 5_000;

interface Ticket {
  hex: string;
  renewAt: number;
  usableUntil: number;
}

interface Waiter {
  resolve: (hex: string) => void;
  reject: (e: CameraViewError) => void;
}

export class CameraWatch implements CameraWatchLike {
  private readonly deps: CameraWatchDeps;
  private current: Ticket | null = null;
  private waiters: Waiter[] = [];
  private retained = 0;
  // A CameraWatch is out and unanswered.
  private pending = false;
  // One is needed and could not be sent yet (no joined session).
  private wanted = false;
  private requestTimer: ReturnType<typeof setTimeout> | null = null;
  private renewTimer: ReturnType<typeof setTimeout> | null = null;
  private resetListeners = new Set<() => void>();
  private participant: { connection: number; yourId: number; caps: number; states: number } | null = null;

  constructor(deps: CameraWatchDeps) {
    this.deps = deps;
  }

  ticket(): Promise<string> {
    const t = this.current;
    if (t !== null && this.deps.now() < t.usableUntil) return Promise.resolve(t.hex);
    return new Promise<string>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.request();
    });
  }

  refresh(stale: string): Promise<string> {
    if (this.current?.hex === stale) this.dropTicket();
    return this.ticket();
  }

  retain(): () => void {
    this.retained++;
    if (this.retained === 1) this.scheduleRenewal();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.retained--;
      if (this.retained === 0) this.clearRenewal();
    };
  }

  onReset(fn: () => void): () => void {
    this.resetListeners.add(fn);
    return () => this.resetListeners.delete(fn);
  }

  // ---- The room session ----------------------------------------------------

  // The room session's CameraViewTicket. `ttlMillis` counts from now: the
  // relay's clock cannot be compared with ours (docs/93 §5.1).
  onViewTicket(ttlMillis: number, ticket: Uint8Array): void {
    this.pending = false;
    this.clearRequestTimer();
    const now = this.deps.now();
    const hex = bytesToHex(ticket);
    this.current = {
      hex,
      renewAt: now + ttlMillis * VIEW_TICKET_RENEW_SHARE,
      usableUntil: now + ttlMillis - Math.min(VIEW_TICKET_MARGIN_MS, ttlMillis / 4),
    };
    for (const w of this.waiters.splice(0)) w.resolve(hex);
    this.scheduleRenewal();
  }

  // A CommandRejected for CameraWatch.
  onRejected(reason: number): void {
    this.pending = false;
    this.clearRequestTimer();
    this.rejectWaiters(reason === ROOM_REJECT_UNSUPPORTED ? 'unsupported' : 'unavailable');
  }

  // Called on every change of the room store.
  onRoomChange(): void {
    const room = this.deps.room();
    if (room.status === 'gone') {
      this.dropTicket();
      this.abandonRequest();
      this.rejectWaiters('gone');
      this.participant = null;
      return;
    }
    if (room.status !== 'joined') return;
    const was = this.participant;
    this.participant = { connection: room.connection, yourId: room.yourId, caps: room.caps, states: room.states };
    if (!room.capable) {
      this.dropTicket();
      this.abandonRequest();
      this.rejectWaiters('unsupported');
      return;
    }
    if (was !== null && (was.connection !== room.connection || was.yourId !== room.yourId || was.caps !== room.caps)) {
      // A new participant (the old ticket names somebody who left), or a room
      // whose capabilities changed (tickets from before are refused).
      log.info('camera view ticket dropped: a new participant, or the room’s capabilities changed.');
      this.dropTicket();
      this.abandonRequest();
      // Faces close and dial again; each waits in ticket() for the new one.
      for (const fn of [...this.resetListeners]) fn();
      if (this.retained > 0 || this.waiters.length > 0) this.request();
      return;
    }
    if (was !== null && was.states !== room.states) {
      // A resync. The faces keep their sessions; the next dial, and the next
      // renewal, use a ticket from the room as it is now.
      this.dropTicket();
      this.abandonRequest();
      if (this.retained > 0 || this.waiters.length > 0) this.request();
      return;
    }
    if (this.wanted) this.request();
  }

  // The room view is going away: forget the ticket, stop every timer and
  // fail whoever is waiting. The object stays usable (a StrictMode remount
  // keeps it), it just holds nothing.
  close(): void {
    this.dropTicket();
    this.abandonRequest();
    this.rejectWaiters('gone');
    this.participant = null;
  }

  // ---- Internals -----------------------------------------------------------

  private request(): void {
    if (this.pending) return;
    const room = this.deps.room();
    if (room.status === 'gone') {
      this.rejectWaiters('gone');
      return;
    }
    if (room.status === 'joined' && !room.capable) {
      this.rejectWaiters('unsupported');
      return;
    }
    if (room.status !== 'joined' || !this.deps.sendWatch()) {
      this.wanted = true; // sent when the room session is back
      return;
    }
    this.wanted = false;
    this.pending = true;
    this.requestTimer = setTimeout(() => {
      this.requestTimer = null;
      this.pending = false;
      this.rejectWaiters('unavailable');
    }, VIEW_TICKET_TIMEOUT_MS);
  }

  private abandonRequest(): void {
    this.pending = false;
    this.wanted = false;
    this.clearRequestTimer();
  }

  private dropTicket(): void {
    this.current = null;
    this.clearRenewal();
  }

  private scheduleRenewal(): void {
    this.clearRenewal();
    const t = this.current;
    if (t === null || this.retained === 0) return;
    this.renewTimer = setTimeout(
      () => {
        this.renewTimer = null;
        this.request();
      },
      Math.max(0, t.renewAt - this.deps.now()),
    );
  }

  private clearRenewal(): void {
    if (this.renewTimer !== null) clearTimeout(this.renewTimer);
    this.renewTimer = null;
  }

  private clearRequestTimer(): void {
    if (this.requestTimer !== null) clearTimeout(this.requestTimer);
    this.requestTimer = null;
  }

  private rejectWaiters(kind: CameraViewFailure): void {
    for (const w of this.waiters.splice(0)) w.reject(new CameraViewError(kind));
  }
}
