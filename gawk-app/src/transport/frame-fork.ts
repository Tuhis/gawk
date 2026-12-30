// Copies of the frames a viewer worker presents, for the main thread to draw
// into a room's merged picture (docs/27 "Rooms"). At most `fps` a second and
// two on their way: a frame held up here is one the decoder can't reuse. The
// newest frame always arrives, late if it has to be, and it is kept: a screen
// that went still before the merge asked has no next frame to send.

import { log } from '../lib/logger';

const MAX_IN_FLIGHT = 2;
// Presentation runs on display ticks, so a frame may be this early.
const SLACK_MS = 4;

export class FrameFork {
  private readonly post: (frame: VideoFrame) => void;
  private readonly now: () => number;
  private intervalMs = 0;
  private last: VideoFrame | null = null;
  private unsent = false;
  private broken = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = 0;
  private lastMs = -Infinity;

  constructor(post: (frame: VideoFrame) => void, now: () => number = () => performance.now()) {
    this.post = post;
    this.now = now;
  }

  // 0 stops it. Starting sends the frame that is up now.
  setRate(fps: number): void {
    if (this.intervalMs === 0) this.unsent = this.last !== null;
    this.intervalMs = fps > 0 ? 1000 / fps : 0;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pump();
  }

  // The caller keeps its frame.
  offer(frame: VideoFrame): void {
    if (this.broken) return;
    this.last?.close();
    this.last = frame.clone();
    this.unsent = true;
    this.pump();
  }

  // The main thread has taken one.
  taken(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
    this.pump();
  }

  private pump(): void {
    if (!this.last || !this.unsent || this.intervalMs === 0 || this.inFlight >= MAX_IN_FLIGHT) return;
    const wait = this.lastMs + this.intervalMs - this.now();
    if (wait > SLACK_MS) {
      this.timer ??= setTimeout(() => {
        this.timer = null;
        this.pump();
      }, wait);
      return;
    }
    this.unsent = false;
    this.lastMs = this.now();
    const frame = this.last.clone();
    try {
      this.post(frame);
      this.inFlight++;
    } catch (e) {
      // This browser can't hand frames between threads: no merged picture.
      log.warn('Frames cannot leave the viewer worker:', e);
      frame.close();
      this.last.close();
      this.last = null;
      this.broken = true;
    }
  }
}
