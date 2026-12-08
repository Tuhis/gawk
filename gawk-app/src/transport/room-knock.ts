// Asking to join a room that asks (R97, docs/100 §5.3). One WebTransport
// session to `CONNECT /room/{code}/knock?name=<nick>`; the relay opens one
// unidirectional stream and writes RoomKnock records on it, each a whole
// snapshot: waiting (with whether anyone inside can answer), then one final
// state. This side sends nothing, ever; closing the session is Cancel.
//
// A knocker is not a participant: nothing here constructs a room session,
// and nothing the relay sends names anyone inside.
//
// Endings:
//   - a final record (admitted with its pass, declined with its cooldown,
//     expired, the room ended, refused) is the answer, whatever the close
//     behind it says;
//   - the first dial refused before the upgrade (404 unknown, 409 the room
//     does not ask, 403 refused or cooling down, 400 no name, 429 limits):
//     the browser hides which, so it is one `onUnavailable`;
//   - a session that ends with no final record (a 4002 drain, a re-homed
//     room; Chrome never reads the close code, docs/gotchas.md) knocks again
//     once, silently: the people inside see the same person arrive again.
//     A second such loss is `onLost`.
//
// The pass an admitted record carries is a credential: it goes to the
// caller, never into a log.

import { log } from '../lib/logger';
import { dialWebTransport, webTransportInit } from './connection';
import {
  ROOM_KNOCK_WAITING,
  RoomRecordReader,
  TYPE_ROOM_KNOCK,
  parseRoomKnock,
  type RoomKnock,
} from './wire';

export interface RoomKnockOptions {
  serverUrl: string;
  certHashHex?: string;
  code: string;
  // The name the people inside see (required, docs/100 OD6).
  nickname: string;
}

export interface RoomKnockCallbacks {
  // A waiting record: still asking. `answerable`: someone inside can answer.
  onWaiting: (answerable: boolean) => void;
  // The knock's final record (admitted, declined, expired, ended, refused).
  // Terminal.
  onFinal: (knock: RoomKnock) => void;
  // Refused before the upgrade on the first dial. Terminal.
  onUnavailable: () => void;
  // Lost twice without an answer. Terminal.
  onLost: () => void;
}

// How many silent re-knocks a lost knock gets (docs/100 §5.3: once).
export const KNOCK_REDIALS = 1;

export class RoomKnockSession {
  private readonly opts: RoomKnockOptions;
  private readonly cb: RoomKnockCallbacks;
  private wt: WebTransport | null = null;
  private dialAbort: AbortController | null = null;
  private stopped = false;
  private attemptNo = 0;
  private redials = 0;

  constructor(opts: RoomKnockOptions, cb: RoomKnockCallbacks) {
    this.opts = opts;
    this.cb = cb;
  }

  // Never throws and never rejects: every outcome is a callback.
  start(): void {
    if (this.stopped) return;
    void this.dial();
  }

  // Cancel: closing the session is the whole of it.
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.dialAbort?.abort();
    this.closeWt();
  }

  private url(): string {
    const base = this.opts.serverUrl.replace(/\/+$/, '');
    const q = new URLSearchParams({ name: this.opts.nickname });
    return `${base}/room/${encodeURIComponent(this.opts.code)}/knock?${q.toString()}`;
  }

  private closeWt(): void {
    const wt = this.wt;
    this.wt = null;
    if (wt === null) return;
    try {
      wt.close();
    } catch {
      // already closed
    }
  }

  private finish(fn: () => void): void {
    if (this.stopped) return;
    this.stopped = true;
    this.closeWt();
    fn();
  }

  private async dial(): Promise<void> {
    const attempt = ++this.attemptNo;
    const dialAbort = new AbortController();
    this.dialAbort = dialAbort;
    let wt: WebTransport;
    try {
      wt = await dialWebTransport(this.url(), webTransportInit({ certHashHex: this.opts.certHashHex }), dialAbort.signal, {
        retry: false,
      });
    } catch (e) {
      if (this.stopped) return;
      log.info(`room knock not opened: ${e instanceof Error ? e.message : String(e)}`);
      // A re-knock that cannot get in is a loss, not a refusal of the first.
      if (attempt === 1) this.finish(() => this.cb.onUnavailable());
      else this.finish(() => this.cb.onLost());
      return;
    } finally {
      if (this.dialAbort === dialAbort) this.dialAbort = null;
    }
    if (this.stopped) {
      try {
        wt.close();
      } catch {
        // already gone
      }
      return;
    }
    this.wt = wt;
    wt.closed.catch(() => {});
    await this.readLoop(wt, attempt);
  }

  private async readLoop(wt: WebTransport, attempt: number): Promise<void> {
    try {
      const streams = wt.incomingUnidirectionalStreams.getReader();
      const first = await streams.read();
      streams.releaseLock();
      if (!first.done && first.value) {
        const reader = (first.value as ReadableStream<Uint8Array>).getReader();
        const records = new RoomRecordReader();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value || value.length === 0) continue;
          for (const rec of records.push(value)) {
            if (this.stopped || this.attemptNo !== attempt) return;
            if (rec.length < 2 || rec[1] !== TYPE_ROOM_KNOCK) continue; // unknown types are ignored
            const knock = parseRoomKnock(rec);
            if (knock.state === ROOM_KNOCK_WAITING) {
              // A re-knock that got in again earns the next drain its own.
              this.redials = 0;
              this.cb.onWaiting(knock.answerable);
              continue;
            }
            this.finish(() => this.cb.onFinal(knock));
            return;
          }
        }
      }
    } catch (e) {
      // A malformed record or a dead session: this knock is over.
      if (!this.stopped) log.info(`room knock ended: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (this.stopped || this.attemptNo !== attempt) return;
    this.lost();
  }

  // The session ended without an answer: knock again once, silently.
  private lost(): void {
    this.closeWt();
    if (this.redials >= KNOCK_REDIALS) {
      this.finish(() => this.cb.onLost());
      return;
    }
    this.redials += 1;
    void this.dial();
  }
}
