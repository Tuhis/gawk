// Looking at a room without joining it (R91 CL9, docs/95 §5.9). One
// WebTransport session to `CONNECT /room/{code}/peek`; the relay opens one
// unidirectional stream and writes RoomPeek records on it: who is in the
// room and whether it has cameras and voice, again whenever that changes.
// This side sends nothing, ever: a stream opened here would be a protocol
// error and close the peek.
//
// The route is its own path so that a relay built before it answers 404
// (a parameter on the join route would be a join there). The browser hides
// that status, as it hides an unknown code's 404 and every other refusal, so
// a first dial that fails means one thing to the caller: no peek to be had,
// carry on as before peeks existed (`onUnavailable`).
//
// The room ending is the record with `ended` set, never the 4007 behind it:
// Chrome does not read a close code this relay sends (docs/gotchas.md). Any
// other end of a peek that had shown something (a drain, a re-homed room,
// the relay's ten-minute limit on one peek) is looked at again, a few times,
// and only while the page is in front: a tab left in the background holds no
// slot on the relay.

import { log } from '../lib/logger';
import { dialWebTransport, webTransportInit } from './connection';
import { RoomRecordReader, TYPE_ROOM_PEEK, parseRoomPeek, type RoomPeek } from './wire';

export interface RoomPeekOptions {
  serverUrl: string;
  // One or more comma-separated pinned hashes (ConnectOptions.certHashHex).
  certHashHex?: string;
  code: string;
  // R97 (docs/100 D14): this page understands Ask to join, so the peek asks
  // with `?ask=1` and the relay sets the "asks" flag. Without it the flag is
  // never set (every parser before R97 rejects it).
  ask?: boolean;
}

export interface RoomPeekCallbacks {
  // A snapshot of a room that is there. Replace, never merge.
  onPeek: (peek: RoomPeek) => void;
  // The room ended while it was being looked at. Terminal.
  onEnded: () => void;
  // No peek: refused before it began (an older relay, an unknown code, a
  // limit), or lost and not had back. Terminal, and never after onEnded.
  onUnavailable: () => void;
}

// How long a peek that connected may take to say anything.
export const PEEK_FIRST_RECORD_TIMEOUT_MS = 5_000;
// The waits before each new look after a peek that had shown something was
// lost; past the last one the peek is unavailable.
export const PEEK_REDIAL_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];

function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

export class RoomPeekSession {
  private readonly opts: RoomPeekOptions;
  private readonly cb: RoomPeekCallbacks;
  private wt: WebTransport | null = null;
  private dialAbort: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private firstRecordTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  // A record has arrived on some attempt: the relay serves peeks and the
  // room was there, so a loss is worth another look.
  private everShown = false;
  // Failed looks since the last record.
  private misses = 0;
  private attemptNo = 0;
  private onVisible: (() => void) | null = null;

  constructor(opts: RoomPeekOptions, cb: RoomPeekCallbacks) {
    this.opts = opts;
    this.cb = cb;
  }

  // Never throws and never rejects: every outcome is a callback.
  start(): void {
    if (this.stopped) return;
    void this.dial();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.clearTimers();
    this.dialAbort?.abort();
    this.closeWt();
  }

  private url(): string {
    const base = this.opts.serverUrl.replace(/\/+$/, '');
    return `${base}/room/${encodeURIComponent(this.opts.code)}/peek${this.opts.ask ? '?ask=1' : ''}`;
  }

  private clearTimers(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.firstRecordTimer !== null) clearTimeout(this.firstRecordTimer);
    this.timer = null;
    this.firstRecordTimer = null;
    if (this.onVisible !== null) {
      document.removeEventListener('visibilitychange', this.onVisible);
      this.onVisible = null;
    }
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

  private finish(outcome: 'ended' | 'unavailable'): void {
    if (this.stopped) return;
    this.stopped = true;
    this.clearTimers();
    this.closeWt();
    if (outcome === 'ended') this.cb.onEnded();
    else this.cb.onUnavailable();
  }

  private async dial(): Promise<void> {
    const attempt = ++this.attemptNo;
    const dialAbort = new AbortController();
    this.dialAbort = dialAbort;
    let wt: WebTransport;
    try {
      // One handshake, no retry: the lobby is waiting on this answer, and
      // "no peek" is an answer it can use.
      wt = await dialWebTransport(this.url(), webTransportInit({ certHashHex: this.opts.certHashHex }), dialAbort.signal, {
        retry: false,
      });
    } catch (e) {
      if (this.stopped) return;
      log.info(`room peek not available: ${e instanceof Error ? e.message : String(e)}`);
      this.lost(attempt);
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
    // The close is told by the read loop ending; this only keeps an
    // unhandled rejection out of the console.
    wt.closed.catch(() => {});
    this.firstRecordTimer = setTimeout(() => {
      this.firstRecordTimer = null;
      if (this.attemptNo === attempt) this.lost(attempt);
    }, PEEK_FIRST_RECORD_TIMEOUT_MS);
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
            if (rec.length < 2 || rec[1] !== TYPE_ROOM_PEEK) continue; // unknown types are ignored
            this.handle(parseRoomPeek(rec));
            if (this.stopped) return;
          }
        }
      }
    } catch (e) {
      // A malformed record or a dead session: both are "this look is over".
      if (!this.stopped) log.info(`room peek ended: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (this.stopped || this.attemptNo !== attempt) return;
    this.lost(attempt);
  }

  private handle(peek: RoomPeek): void {
    if (this.firstRecordTimer !== null) {
      clearTimeout(this.firstRecordTimer);
      this.firstRecordTimer = null;
    }
    if (peek.ended) {
      this.finish('ended');
      return;
    }
    this.everShown = true;
    this.misses = 0;
    this.cb.onPeek(peek);
  }

  // This look is over without the room having ended.
  private lost(attempt: number): void {
    if (this.stopped || this.attemptNo !== attempt) return;
    if (this.firstRecordTimer !== null) {
      clearTimeout(this.firstRecordTimer);
      this.firstRecordTimer = null;
    }
    this.closeWt();
    // Invalidate the attempt: its read loop, if still running, must not
    // report a second loss.
    this.attemptNo += 1;
    if (!this.everShown || this.misses >= PEEK_REDIAL_DELAYS_MS.length) {
      this.finish('unavailable');
      return;
    }
    const delay = PEEK_REDIAL_DELAYS_MS[this.misses];
    this.misses += 1;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.redialWhenVisible();
    }, delay);
  }

  private redialWhenVisible(): void {
    if (this.stopped) return;
    if (!pageHidden()) {
      void this.dial();
      return;
    }
    const onVisible = () => {
      if (pageHidden()) return;
      document.removeEventListener('visibilitychange', onVisible);
      if (this.onVisible === onVisible) this.onVisible = null;
      if (!this.stopped) void this.dial();
    };
    this.onVisible = onVisible;
    document.addEventListener('visibilitychange', onVisible);
  }
}
