// Reconnecting wrapper around ViewerPipeline. The pipeline is deliberately
// single-shot (its stopping latch and decoder chain aren't restartable), so
// each attempt builds a fresh one — decoder/reassembler/WebTransport
// teardown-recreate comes for free.
//
// Policy: a WebTransportError exposes no HTTP status, so a 404 (no such
// broadcast), a bad cert hash and a wrong URL are indistinguishable in JS.
// The rule that sidesteps this: a session that never connected fails fatally
// (no retry); a session that drops after connecting reconnects with backoff.
// Refusals that need a different story are therefore answered on an
// upgraded session closed with a code: capacity (4012 PopUplinkFull, 4018
// BroadcastFull, 4019 RelayFull) connects, closes, and retries every 20 s
// outside the budget (isCapacityRefusal).

import type { AudioTapEvent } from './fmp4-muxer';
import { log } from '../lib/logger';
import type { ConnectOptions } from './connection';
import type { LocalRelayEvent } from './local-relay';
import { ViewerPipeline, type ViewerCallbacks, type ViewerStats } from './viewer';
import type { DecodedAudioChunk } from './audio-decode';
import type { ReleasedFrame } from './reorder-buffer';
import {
  CLOSE_CODE_TERMINATED_BY_OPERATOR,
  type DecoderConfigMessage,
  type RelayIdentityMessage,
  type TelemetryHelloMessage,
} from './wire';
import type { DecodedFrame } from '../media/decoder';
import {
  RECONNECT_MAX_ATTEMPTS,
  broadcasterStoppedRetryMs,
  isBroadcasterStopped,
  isCapacityRefusal,
  isTerminalViewerClose,
  reconnectDelayMs,
  shortSessionRetryMs,
  SHORT_SESSION_MS,
  type ReconnectInfo,
} from './reconnect';

// The reconnect policy lives in reconnect.ts (shared with the broadcaster's
// auto-resume); re-exported so existing importers keep working.
export {
  ABRUPT_DROP_RETRY_DELAY_MS,
  BROADCASTER_STOPPED_RETRY_MS,
  FULL_RETRY_MS,
  RECONNECT_MAX_ATTEMPTS,
  reconnectDelayMs,
  type ReconnectInfo,
} from './reconnect';

// The user-facing classification of a viewer failure. Derived structurally
// (which callback/rejection fired), never by sniffing error messages:
// - 'unreachable': the first connect failed — we never saw the stream. A
//   WebTransportError hides the HTTP status, so "no such broadcast" (404),
//   a bad cert and a dead relay all land here (see the policy note above);
//   the UI copy hedges toward the common case. "Full" no longer does: the
//   relay says so with a close code.
// - 'lost': we were watching and the reconnect budget ran out.
// - 'unplayable': fatal by pipeline verdict (e.g. undecodable codec) —
//   retrying would fail identically.
// - 'broadcast-full' / 'relay-full': the relay refused this viewer for
//   capacity (4018 / 4019). Not fatal: the session retries every 20 s, and
//   the screen shows the card while it does (useViewerConnection derives the
//   kind from the reconnect's close code; ViewerSession never reports it as
//   an error).
export type ViewerErrorKind = 'unreachable' | 'lost' | 'unplayable' | 'broadcast-full' | 'relay-full';

// Why the session ended for good — carried to the UI so the end card can say
// something true rather than one string for every ending. Typed rather than
// passing the raw close code because the screen must not re-derive wire
// semantics.
// - 'normal': the user stopped, or the relay ended the broadcast (4000).
// - 'moderated': close code 4006 — the operator terminated this broadcast.
//   Telling the viewer is the whole reason 4006 exists as a code of its own
//   instead of reusing 4000.
// - 'stopped': close code 4014 — the broadcaster pressed Stop. Never an
//   onEnded reason: the session reports it through onStopped and waits for a
//   restart (docs/79 D7). Here because the screens render it as an ending.
export type ViewerEndReason = 'normal' | 'moderated' | 'stopped';

export interface ViewerSessionCallbacks {
  onDecodedFrame: (decoded: DecodedFrame) => void;
  onConfig: (config: DecoderConfigMessage) => void;
  onStats: (stats: ViewerStats) => void;
  // Fired after every successful connect, initial or re-.
  onConnected: () => void;
  // Fired when a reconnect attempt has been scheduled. Not for the waiting
  // redials after onStopped: those are not a reconnect the viewer sees.
  onReconnecting: (info: ReconnectInfo) => void;
  // The broadcaster stopped (close code 4014, docs/79 D7): fired once per
  // stop. The session is NOT over. It keeps redialling the same code and
  // fires onConnected when a broadcast is back, or onEnded if a terminal
  // code or the user ends the wait.
  onStopped: () => void;
  // Fatal: the initial connect failed (rethrown from start() too) or the
  // reconnect budget is exhausted.
  onError: (err: Error) => void;
  // The session is over for good: user stop, or after a fatal error. The
  // reason drives the end-card copy; every call site decides it explicitly.
  onEnded: (reason: ViewerEndReason) => void;
  // Decoded audio, and the sink-reset signal. Forwarded verbatim from each
  // pipeline attempt — a reconnect builds a fresh pipeline, and the new one's
  // first packets need a re-anchored sink.
  onAudioChunk?: (chunk: DecodedAudioChunk) => void;
  onAudioReset?: () => void;
  // The encoded-frame fork for the fMP4 muxer, forwarded from every pipeline
  // attempt so the mux stream continues across reconnects. Absent = no fork is
  // ever installed (non-gated devices).
  onReleasedFrame?: (frame: ReleasedFrame) => void;
  // The same muxer's encoded audio, likewise from every attempt.
  onAudioMux?: (ev: AudioTapEvent) => void;
  // The telemetry identity, forwarded from every pipeline attempt. A reconnect
  // is a NEW relay session and gets a NEW token, so this fires again — the
  // collector must treat each as a fresh session rather than as a repeat of the
  // first.
  onTelemetryHello?: (hello: TelemetryHelloMessage) => void;
  onTelemetryEndpoint?: (url: string) => void;
  // R74: 0x18 / 0x19 from every pipeline attempt.
  onLocalRelay?: (ev: LocalRelayEvent) => void;
  // R100 (docs/103 D3): the relay's identity, from every pipeline attempt.
  onRelayIdentity?: (identity: RelayIdentityMessage) => void;
}

// The subset of ViewerPipeline the session drives; injectable for tests.
export interface PipelineHandle {
  start(): Promise<void>;
  stop(): Promise<void>;
  // R100 (docs/103 D4); optional so test pipelines compile.
  sendReport?(report: Uint8Array): Promise<Uint8Array | null>;
}

export type PipelineFactory = (
  serverUrl: string,
  broadcastId: string,
  connectOpts: ConnectOptions,
  callbacks: ViewerCallbacks,
) => PipelineHandle;

const defaultFactory: PipelineFactory = (url, id, opts, cbs) => new ViewerPipeline(url, id, opts, cbs);

export class ViewerSession {
  private serverUrl: string;
  private broadcastId: string;
  private connectOpts: ConnectOptions;
  private cb: ViewerSessionCallbacks;
  private createPipeline: PipelineFactory;

  private pipeline: PipelineHandle | null = null;
  private starting: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  // Pipelines built so far: every one after the first is a rejoin (R59).
  private pipelinesBuilt = 0;
  private stopped = false;
  private lastReason = 'session closed';
  private lastCloseCode: number | null = null;
  // Set when the pipeline reported a non-recoverable error (e.g. an unsupported
  // codec). Reconnecting can't help, so the session surfaces it and stops.
  private lastFatal = false;
  // Between a 4014 and the next successful dial (docs/79 D7).
  private waitingForRestart = false;
  // The waiting redials' jitter source; injectable so tests are exact.
  private random: () => number;
  // The clock session lifetimes are measured on; injectable for tests.
  private now: () => number;
  // When the current pipeline connected, or null while none is connected.
  private connectedAt: number | null = null;
  // Consecutive connected sessions that died young and abruptly (see
  // SHORT_SESSION_MS); one that held resets it.
  private youngDeaths = 0;

  constructor(
    serverUrl: string,
    broadcastId: string,
    connectOpts: ConnectOptions,
    callbacks: ViewerSessionCallbacks,
    createPipeline: PipelineFactory = defaultFactory,
    random: () => number = Math.random,
    now: () => number = () => performance.now(),
  ) {
    this.serverUrl = serverUrl;
    this.broadcastId = broadcastId;
    this.connectOpts = connectOpts;
    this.cb = callbacks;
    this.createPipeline = createPipeline;
    this.random = random;
    this.now = now;
  }

  // Rejects on first-connect failure (fatal by policy); nothing is retried
  // and no callbacks fire — the caller owns the error surface for this case.
  async start(): Promise<void> {
    const p = this.buildPipeline();
    this.pipeline = p;
    this.starting = p.start();
    try {
      await this.starting;
    } catch (e) {
      this.pipeline = null;
      throw e;
    } finally {
      this.starting = null;
    }
    if (!this.stopped) {
      this.connectedAt = this.now();
      this.cb.onConnected();
    }
  }

  // Idempotent; cancels a pending backoff timer or tears down the live
  // pipeline. Always ends with exactly one onEnded.
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;

    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
      this.cb.onEnded('normal');
      return;
    }
    if (this.starting) {
      // A connect is in flight; settle it before tearing down.
      await this.starting.catch(() => {});
    }
    if (this.pipeline) {
      // Fires the inner onEnded, which we forward.
      await this.pipeline.stop();
    } else {
      this.cb.onEnded('normal');
    }
  }

  // R100 (docs/103 D4): one encoded Report on the connected attempt's
  // session; null while none is connected.
  sendReport(report: Uint8Array): Promise<Uint8Array | null> {
    if (this.stopped || this.starting !== null) return Promise.resolve(null);
    return this.pipeline?.sendReport?.(report) ?? Promise.resolve(null);
  }

  // The end reason for whatever close code ended the last attempt. Only 4006
  // is distinguishable to a viewer; every other terminal ending reads the same
  // ("the stream is over") whether the broadcaster stopped or the relay did.
  private endReason(): ViewerEndReason {
    return this.lastCloseCode === CLOSE_CODE_TERMINATED_BY_OPERATOR ? 'moderated' : 'normal';
  }

  private buildPipeline(): PipelineHandle {
    this.lastCloseCode = null;
    this.lastFatal = false;
    const inner: ViewerCallbacks = {
      onDecodedFrame: (d) => this.cb.onDecodedFrame(d),
      onConfig: (c) => this.cb.onConfig(c),
      onStats: (s) => this.cb.onStats(s),
      // Reason capture only: the pipeline's fail() follows up with onEnded
      // via its own stop(), and that is where we act. Acting here too would
      // surface a fatal error before every reconnect.
      onError: (e) => {
        this.lastReason = e.message;
        if ('closeCode' in (e as any)) {
          this.lastCloseCode = (e as any).closeCode;
        }
        if ((e as { fatal?: boolean }).fatal) {
          this.lastFatal = true;
        }
      },
      onEnded: () => this.handlePipelineEnded(),
      ...(this.cb.onAudioChunk ? { onAudioChunk: (c) => this.cb.onAudioChunk?.(c) } : {}),
      ...(this.cb.onAudioReset ? { onAudioReset: () => this.cb.onAudioReset?.() } : {}),
      ...(this.cb.onReleasedFrame ? { onReleasedFrame: (f) => this.cb.onReleasedFrame?.(f) } : {}),
      ...(this.cb.onAudioMux ? { onAudioMux: (ev) => this.cb.onAudioMux?.(ev) } : {}),
      ...(this.cb.onTelemetryHello ? { onTelemetryHello: (h) => this.cb.onTelemetryHello?.(h) } : {}),
      ...(this.cb.onTelemetryEndpoint ? { onTelemetryEndpoint: (u: string) => this.cb.onTelemetryEndpoint?.(u) } : {}),
      ...(this.cb.onLocalRelay ? { onLocalRelay: (ev: LocalRelayEvent) => this.cb.onLocalRelay?.(ev) } : {}),
      ...(this.cb.onRelayIdentity
        ? { onRelayIdentity: (id: RelayIdentityMessage) => this.cb.onRelayIdentity?.(id) }
        : {}),
    };
    // A reconnect means a fresh pipeline on a possibly-restarted timeline —
    // reset the sink before its first packets land.
    this.cb.onAudioReset?.();
    // Every pipeline after the first is this viewer reconnecting, and says so
    // on the dial so the relay counts one viewer, not one per attempt (R59).
    const opts = this.pipelinesBuilt++ > 0 ? { ...this.connectOpts, rejoin: true } : this.connectOpts;
    return this.createPipeline(this.serverUrl, this.broadcastId, opts, inner);
  }

  private handlePipelineEnded(): void {
    this.pipeline = null;
    const lived = this.connectedAt === null ? null : this.now() - this.connectedAt;
    this.connectedAt = null;
    // Only an abrupt death counts: a coded close is the relay's own word (a
    // drain, an eviction) and keeps its policy.
    if (lived !== null && lived < SHORT_SESSION_MS && this.lastCloseCode === null) {
      this.youngDeaths++;
    } else {
      this.youngDeaths = 0;
    }
    if (this.stopped) {
      this.cb.onEnded(this.endReason());
      return;
    }
    // 4000 (broadcast ended) and 4006 (terminated by the operator) both mean
    // stay down — see isTerminalViewerClose.
    if (isTerminalViewerClose(this.lastCloseCode)) {
      log.info(`Broadcast ended by server (code ${this.lastCloseCode}). Stopping.`);
      this.stopped = true;
      this.cb.onEnded(this.endReason());
      return;
    }
    if (this.lastFatal) {
      // Unplayable stream (e.g. unsupported codec): surface it and stop — no
      // reconnect, since every retry would fail identically.
      log.info('Viewer stopping: stream not playable. No reconnect.');
      this.stopped = true;
      const err = new Error(this.lastReason) as Error & { fatal?: boolean };
      err.fatal = true;
      this.cb.onError(err);
      this.cb.onEnded('normal');
      return;
    }
    if (isBroadcasterStopped(this.lastCloseCode)) {
      log.info('Broadcaster stopped (code 4014). Waiting for a restart on this code.');
      this.waitingForRestart = true;
      this.attempt = 0;
      this.cb.onStopped();
      this.scheduleRestartDial();
      return;
    }
    this.scheduleReconnect();
  }

  // docs/79 D7: the ended card is up, and this redials quietly on a fixed
  // cadence. No onReconnecting (the screen must not swap the card for a
  // "Reconnecting…" pill) and no budget: the browser can't read the 404 a
  // missing broadcast answers with, so every failure looks the same and all
  // of them mean "not back yet".
  private scheduleRestartDial(): void {
    const delayMs = broadcasterStoppedRetryMs(this.random);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tryReconnect();
    }, delayMs);
  }

  private scheduleReconnect(): void {
    // A capacity refusal (4012, 4018, 4019) is the relay answering, not
    // failing: it never spends the budget (docs/76 item 28), so the 20 s
    // retries go on until a slot frees.
    this.attempt = isCapacityRefusal(this.lastCloseCode) ? 1 : this.attempt + 1;
    if (this.attempt > RECONNECT_MAX_ATTEMPTS) {
      this.cb.onError(
        new Error(`reconnect failed after ${RECONNECT_MAX_ATTEMPTS} attempts: ${this.lastReason}`),
      );
      return;
    }
    // attempt === 1 here always means a *connected* session just died (a
    // failed reconnect dial re-schedules at attempt 2+), so the close-code
    // fast paths (4002 ⇒ 0 ms, abrupt ⇒ 250 ms) never apply to dial failures.
    const delayMs =
      this.attempt === 1 && this.youngDeaths > 0
        ? shortSessionRetryMs(this.youngDeaths)
        : reconnectDelayMs(this.attempt, this.lastCloseCode);
    log.info(`Viewer reconnect attempt ${this.attempt}/${RECONNECT_MAX_ATTEMPTS} in ${delayMs}ms (${this.lastReason})`);
    this.cb.onReconnecting({
      attempt: this.attempt,
      delayMs,
      reason: this.lastReason,
      closeCode: this.lastCloseCode,
    });
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tryReconnect();
    }, delayMs);
  }

  private async tryReconnect(): Promise<void> {
    if (this.stopped) return;
    const p = this.buildPipeline();
    this.pipeline = p;
    this.starting = p.start();
    try {
      await this.starting;
    } catch (e) {
      // Failed reconnects consume the budget so an unreachable/full relay
      // burns out (~100s) instead of looping forever.
      this.pipeline = null;
      this.lastReason = e instanceof Error ? e.message : String(e);
      if ('closeCode' in (e as any)) {
        this.lastCloseCode = (e as any).closeCode;
      } else {
        this.lastCloseCode = null;
      }
      // stop() raced this attempt and fires the one onEnded itself.
      if (this.stopped) return;
      if (isTerminalViewerClose(this.lastCloseCode)) {
        log.info(`Broadcast ended by server during reconnect (code ${this.lastCloseCode}).`);
        this.stopped = true;
        this.cb.onEnded(this.endReason());
        return;
      }
      if (this.waitingForRestart) {
        this.scheduleRestartDial();
        return;
      }
      this.scheduleReconnect();
      return;
    } finally {
      this.starting = null;
    }
    if (this.stopped) return; // stop() raced the connect and owns teardown
    this.attempt = 0;
    this.waitingForRestart = false;
    this.connectedAt = this.now();
    this.cb.onConnected();
  }
}
