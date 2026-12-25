// R102 (docs/105 D4, D5): what may leave a broadcast that shares part of a
// screen. Every captured frame goes through here, and nothing is sent unless a
// target (an area, or the whole screen when the broadcaster chose it) fits the
// source it came from.
//
// - Held: the editor is open, or the source changed shape. Frames are only
//   kept, newest one, uncropped.
// - Resuming: the editor closed. Frames are skipped for SETTLE_MS, because one
//   captured before the close can arrive after it. Then the first picture goes
//   out as a keyframe. A still screen may deliver none, so STILL_MS later the
//   kept frame is sent instead: had the editor been on the captured screen,
//   closing it would have changed that screen and brought a newer frame.
// - Until that keyframe has left, the kept frame is offered again. Without
//   it, viewers and the relay's cache would stay on the old area, which may
//   have been moved to hide something.

import { targetPixels, type AreaCommand, type AreaTarget, type PixelRect } from '../media/area';

// Above the capture-to-arrival delay. Not measured on real screens yet
// (docs/105 PA0), so generous.
export const SETTLE_MS = 500;
export const STILL_MS = 250;
const RETRY_MS = 100;

export interface AreaStreamDeps {
  // Milliseconds on the clock captured frames are stamped with.
  now: () => number;
  // Whether a picture could go anywhere right now.
  canSend: () => boolean;
  // Sends this part of the frame and takes the frame. `area` is null for the
  // whole screen. `first`: make it a keyframe and skip the fps gate. True when
  // the encoder took it.
  send: (frame: VideoFrame, area: PixelRect | null, first: boolean) => boolean;
  // The target no longer fits, so the stream is held until a new one comes.
  onNeeded: () => void;
}

export class AreaStream {
  private held = true;
  private target: AreaTarget | null = null;
  private kept: VideoFrame | null = null;
  private settleUntil = 0;
  // The first picture since the stream resumed: whether the encoder took it,
  // the timestamp it had, and whether its keyframe came out.
  private submitted = false;
  private firstStampUs = 0;
  private encoded = true;
  // The GOP of that keyframe, until it is known to have reached the relay.
  private gop: number | null = null;
  private lastStampUs = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;
  // Bumped by every hold: work begun before it must not be sent after it.
  epoch = 0;
  private readonly deps: AreaStreamDeps;

  constructor(deps: AreaStreamDeps) {
    this.deps = deps;
  }

  get current(): AreaTarget | null {
    return this.target;
  }

  get isHeld(): boolean {
    return this.held;
  }

  // Returns whether the stream is running after the command.
  command(cmd: AreaCommand): boolean {
    if (cmd.op === 'hold') {
      this.hold();
      return false;
    }
    const target = cmd.op === 'apply' ? cmd.target : this.target;
    if (target === null || (this.kept && !this.fits(target, this.kept))) {
      this.hold();
      this.deps.onNeeded();
      return false;
    }
    this.target = target;
    this.held = false;
    this.settleUntil = this.deps.now() + SETTLE_MS;
    this.expectFirst(SETTLE_MS + STILL_MS);
    return true;
  }

  // A captured frame, which this takes.
  offer(frame: VideoFrame): void {
    this.kept?.close();
    this.kept = frame.clone();
    if (this.held || this.deps.now() < this.settleUntil) {
      frame.close();
      return;
    }
    this.pass(frame);
  }

  // A keyframe came out of the encoder and was handed to the transport.
  keyframeEncoded(timestampUs: number, gop: number): void {
    if (this.encoded || !this.submitted || timestampUs < this.firstStampUs) return;
    this.encoded = true;
    this.gop = gop;
    this.clearTimer();
  }

  // A keyframe left for good, or didn't. `newest`: no later one was made.
  keyframeEnded(gop: number, arrived: boolean, newest: boolean): void {
    if (this.gop === null || gop < this.gop) return;
    if (arrived) this.gop = null;
    else if (newest && !this.held) this.expectFirst(0);
  }

  // A new relay session knows no picture of this broadcast.
  sessionResumed(): void {
    if (!this.held && this.target !== null) this.expectFirst(Math.max(0, this.settleUntil - this.deps.now()) + STILL_MS);
  }

  close(): void {
    this.hold();
    this.kept?.close();
    this.kept = null;
  }

  private hold(): void {
    this.held = true;
    this.epoch++;
    this.clearTimer();
  }

  private fits(target: AreaTarget, frame: VideoFrame): boolean {
    return targetPixels(target, { width: frame.displayWidth, height: frame.displayHeight }) !== null;
  }

  private pass(frame: VideoFrame): void {
    const target = this.target;
    const px = target && targetPixels(target, { width: frame.displayWidth, height: frame.displayHeight });
    if (!px) {
      frame.close();
      this.hold();
      this.deps.onNeeded();
      return;
    }
    // Behind a kept frame that was stamped later than it was captured.
    if (frame.timestamp <= this.lastStampUs) {
      frame.close();
      return;
    }
    this.lastStampUs = frame.timestamp;
    const first = !this.submitted;
    if (first) this.firstStampUs = frame.timestamp;
    // Set first: the encoder may answer before send() returns.
    this.submitted = true;
    if (!this.deps.send(frame, target === 'whole' ? null : px, first) && first) this.submitted = false;
  }

  private expectFirst(delayMs: number): void {
    this.submitted = false;
    this.encoded = false;
    this.gop = null;
    this.retryIn(delayMs);
  }

  private retryIn(delayMs: number): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.held || this.encoded) return;
      // Armed first: a send can finish the wait before it returns.
      this.retryIn(RETRY_MS);
      if (this.kept && this.deps.canSend()) {
        this.pass(new VideoFrame(this.kept, { timestamp: Math.round(this.deps.now() * 1000) }));
      }
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
