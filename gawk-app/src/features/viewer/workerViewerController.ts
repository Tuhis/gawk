// Imperative glue between React and the viewer Web Worker, kept out of the
// component so the effect code stays legible. Owns the one-shot
// OffscreenCanvas transfer and the boot handshake; the pipeline/reconnect logic
// lives in the worker's ViewerWorkerCore.
//
// Lifecycle contract: construct once per <canvas> (the transfer is one-shot and
// cannot be repeated or reversed), drive with start()/stop() across broadcasts,
// dispose() on teardown.

import { getRuntimeConfig } from '../../config';
import { log } from '../../lib/logger';
import type { ViewerDeliveryMode } from '../../transport/resilient';
import type { StripeMode } from '../../transport/stripe';
import type { ConnectOptions } from '../../transport/connection';
import type { AudioMuxCodec } from '../../transport/fmp4-muxer';
import type { PlayoutMode } from '../../transport/playout';
import type {
  ViewerWorkerCommand,
  ViewerWorkerEvent,
  ViewerWorkerOutbound,
} from '../../transport/viewer-worker-core';

// How long to wait for the worker's boot handshake before falling back. The
// worker posts 'boot' as soon as its module evaluates, so this only has to
// cover fetching the script.
const BOOT_TIMEOUT_MS = 2000;

export interface StartParams {
  serverUrl: string;
  broadcastId: string;
  connectOpts: ConnectOptions;
}

export interface WorkerViewerCallbacks {
  onEvent: (ev: ViewerWorkerEvent) => void;
  // The worker reported it lacks the codecs/transport it needs, or never booted
  // at all (before any canvas transfer) — caller should fall back to the
  // main-thread pipeline.
  onUnsupported: () => void;
}

export interface WorkerViewerOptions {
  // Request the encoded-frame mux fork at init. Set only on gated
  // (element-fullscreen-less) devices — when false, the init message carries
  // no mux flag and no mux code runs in the worker.
  presentationMux?: boolean;
}

export class WorkerViewerController {
  private worker: Worker | null = null;
  private canvas: HTMLCanvasElement;
  private cb: WorkerViewerCallbacks;
  private presentationMux: boolean;

  private booted = false;
  private bootFailed = false;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private supported = false;
  private canvasTransferred = false;
  private disposed = false;
  private pendingStart: StartParams | null = null;
  private armRequested = false;
  private armSent = false;
  // Audio is armed separately because it becomes known later — the
  // Opus-in-MP4 verdict needs the stream's audio config, which arrives (at 1 Hz)
  // well after the video arm. A second `arm` is idempotent in the worker.
  private armAudioRequested = false;
  // Disarms the worker has not acknowledged: segments arriving meanwhile are
  // the old muxer's, and must not reach the next arm's presenter.
  private pendingDisarms = 0;
  // A room's merged picture: who takes the tapped frames, and how many.
  private onFrame: ((frame: VideoFrame) => void) | null = null;
  private tapFps = 0;
  private tapSent = true;
  private armAudioSent = false;
  private armAudioCodec: AudioMuxCodec | null = null;
  // R100: reports waiting for the worker's answer, by request id.
  private reports = new Map<number, (reply: Uint8Array | null) => void>();
  private nextReport = 1;

  constructor(canvas: HTMLCanvasElement, cb: WorkerViewerCallbacks, opts: WorkerViewerOptions = {}) {
    this.canvas = canvas;
    this.cb = cb;
    this.presentationMux = opts.presentationMux ?? false;
    let worker: Worker;
    try {
      worker = new Worker(new URL('../../transport/viewer.worker.ts', import.meta.url), {
        type: 'module',
      });
    } catch (e) {
      // e.g. a CSP worker-src violation.
      this.failBoot(e);
      return;
    }
    this.worker = worker;
    worker.onmessage = (e: MessageEvent) => this.onMessage(e.data as ViewerWorkerOutbound);
    // A script that fails to load (a tab from before a deploy asking for the
    // old hashed chunk) or throws while evaluating never posts 'boot'.
    worker.onerror = (e) => this.failBoot(e);
    this.bootTimer = setTimeout(() => this.failBoot('boot timed out'), BOOT_TIMEOUT_MS);
  }

  // Only before boot: the canvas is transferred after a successful boot, so
  // until then it is still free for the main-thread pipeline. A worker error
  // after boot is the worker's own business, not a reason to fall back.
  private failBoot(reason: unknown): void {
    if (this.booted || this.bootFailed || this.disposed) return;
    this.bootFailed = true;
    this.clearBootTimer();
    this.worker?.terminate();
    log.warn('Viewer worker failed to boot; using the main-thread pipeline:', reason);
    this.cb.onUnsupported();
  }

  private clearBootTimer(): void {
    if (this.bootTimer !== null) clearTimeout(this.bootTimer);
    this.bootTimer = null;
  }

  private onMessage(msg: ViewerWorkerOutbound): void {
    if (msg.type === 'boot') {
      // Too late: the caller has fallen back and may be drawing to the canvas.
      if (this.bootFailed) return;
      this.clearBootTimer();
      this.booted = true;
      this.supported = msg.supported;
      if (!msg.supported) {
        this.cb.onUnsupported();
        return;
      }
      if (this.pendingStart) this.flushStart();
      return;
    }
    if (this.disposed) return;
    if (msg.type === 'tappedFrame') {
      if (this.onFrame) this.onFrame(msg.frame);
      else msg.frame.close();
      this.post({ type: 'frameTaken' });
      return;
    }
    if (msg.type === 'muxDisarmed') {
      this.pendingDisarms--;
      return;
    }
    if (msg.type === 'muxSegment' && this.pendingDisarms > 0) return;
    if (msg.type === 'reportResult') {
      const done = this.reports.get(msg.id);
      this.reports.delete(msg.id);
      done?.(msg.reply);
      return;
    }
    this.cb.onEvent(msg);
  }

  // R100 (docs/103 D4): one encoded Report on the worker's live session;
  // resolves to the relay's answer, or null when there is none.
  sendReport(report: Uint8Array): Promise<Uint8Array | null> {
    if (!this.worker || this.disposed || !this.booted || !this.supported) return Promise.resolve(null);
    const id = this.nextReport++;
    return new Promise((resolve) => {
      this.reports.set(id, resolve);
      this.post({ type: 'report', id, report });
    });
  }

  private post(cmd: ViewerWorkerCommand, transfer?: Transferable[]): void {
    this.worker?.postMessage(cmd, transfer ?? []);
  }

  private flushStart(): void {
    const params = this.pendingStart;
    if (!params || this.disposed) return;
    if (!this.canvasTransferred) {
      const offscreen = this.canvas.transferControlToOffscreen();
      this.canvasTransferred = true;
      // The mux flag is spread in only when set, so a non-gated init message
      // carries no trace of it. The runtime config always travels: the worker
      // has no window to read config.js's values from.
      this.post(
        {
          type: 'init',
          canvas: offscreen,
          config: getRuntimeConfig(),
          ...(this.presentationMux ? { presentationMux: true } : {}),
        },
        [offscreen],
      );
    }
    if (!this.tapSent) this.sendTap();
    this.post({ type: 'start', ...params });
    this.flushArm();
  }

  private flushArm(): void {
    if (!this.canvasTransferred || this.disposed) return;
    if (this.armRequested && !this.armSent) {
      this.post({ type: 'arm' });
      this.armSent = true;
    }
    // After the video arm: the worker starts its muxer on the first arm, and
    // only the video arm comes after the screen has registered a segment sink.
    if (this.armSent && this.armAudioRequested && !this.armAudioSent && this.armAudioCodec) {
      this.post({ type: 'arm', audio: this.armAudioCodec });
      this.armAudioSent = true;
    }
  }

  // (Re)start a session. Buffered until the boot handshake completes; a repeat
  // call (broadcast-id change) supersedes inside the worker core.
  start(params: StartParams): void {
    if (this.disposed) return;
    this.pendingStart = params;
    if (this.booted && this.supported) this.flushStart();
  }

  stop(): void {
    this.pendingStart = null;
    if (this.booted && this.supported && this.canvasTransferred) this.post({ type: 'stop' });
  }

  // Apply the playout mode inside the worker context.
  // Safe at any lifecycle point — worker messages queue until the shell runs,
  // and the setting is module state there, independent of start/stop.
  setPlayoutMode(mode: PlayoutMode): void {
    if (this.disposed) return;
    this.post({ type: 'playout', mode });
  }

  // The interpolation toggle, same crossing semantics.
  setInterpolation(enabled: boolean): void {
    if (this.disposed) return;
    this.post({ type: 'interpolation', enabled });
  }

  // The audio sink's ~4 Hz playhead report.
  // Fire-and-forget: a dropped report just means the worker keeps the
  // previous mapping, and a stale one falls back to the arrival baseline.
  sendAudioPlayhead(heardUs: number | null, atEpochMs: number): void {
    if (this.disposed) return;
    this.post({ type: 'audioPlayhead', heardUs, atEpochMs });
  }

  // The delivery mode for the worker context. Callers send it before
  // start() (worker messages process in order), so the wider profile is live
  // before the session's first frame.
  setViewerDeliveryMode(mode: ViewerDeliveryMode): void {
    if (this.disposed) return;
    this.post({ type: 'resilient', mode });
  }

  // The stripe mode — a LIVE flip, never a reconnect:
  // engagement is in-band (leg dials + the 0x10 level protocol), so the
  // worker's controller applies the change at its next decide().
  setStripeMode(mode: StripeMode): void {
    if (this.disposed) return;
    this.post({ type: 'stripeMode', mode });
  }

  // Start the worker muxer (gated devices, at `watching`). Sent at most
  // once until a disarm — the muxer and its output timeline survive
  // reconnects. Buffered until the canvas/init exist. Guarded on the mux
  // opt-in so a non-gated worker never receives an arm (it would ignore it,
  // but the message itself is the contract).
  armPresentation(): void {
    if (this.disposed || this.armRequested || !this.presentationMux) return;
    this.armRequested = true;
    this.flushArm();
  }

  // Copies of the presented frames, at most `fps` a second; 0 stops them.
  setFrameTap(fps: number, onFrame: ((frame: VideoFrame) => void) | null): void {
    if (this.disposed) return;
    this.onFrame = onFrame;
    if (this.tapFps === fps) return;
    this.tapFps = fps;
    this.tapSent = false;
    if (this.canvasTransferred) this.sendTap();
  }

  private sendTap(): void {
    this.tapSent = true;
    this.post({ type: 'frameTap', fps: this.tapFps });
  }

  // Stop muxing: a room's tile that is no longer the one fullscreen would
  // present. The worker keeps the audio verdict for the next arm.
  disarmPresentation(): void {
    if (this.disposed || !this.armRequested) return;
    this.armRequested = false;
    if (!this.armSent) return;
    this.armSent = false;
    this.pendingDisarms++;
    this.post({ type: 'disarm' });
  }

  // Start muxing the encoded audio lane too (the screen calls this
  // once the audio config has probed supported). Never un-armed — an audio track
  // that stopped is handled in the presenter, not by silencing the fork.
  armPresentationAudio(codec: AudioMuxCodec): void {
    if (this.disposed || this.armAudioRequested || !this.presentationMux) return;
    this.armAudioRequested = true;
    this.armAudioCodec = codec;
    this.flushArm();
  }

  dispose(): void {
    this.disposed = true;
    this.clearBootTimer();
    this.worker?.terminate();
    for (const done of this.reports.values()) done(null);
    this.reports.clear();
  }
}
