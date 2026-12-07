// Pre-encode frame preprocessing for the ladder: framerate gating
// (timestamp-based dropping) and resolution scaling (OffscreenCanvas).
// Runs between capture and encoder; capture always stays at native, and the
// native framerate rung is never gated.

import { computeTargetSize, type FramerateRung, type ResolutionRung } from './ladder';

// Timestamp-based frame gate. Maintains a virtual schedule (nextDueUs)
// advanced by the target interval; frames arriving before their slot are
// dropped. A gap larger than one interval (capture stall, target change)
// re-anchors the schedule — we never burst to "catch up".
//
// A frame up to a quarter interval early still takes its slot: capture
// timestamps carry event-loop jitter, and a strict test drops ~10% of a
// source running at or just under the target. The schedule still advances a
// full interval per accepted frame, so the output never exceeds the target.
export class FpsGate {
  private intervalUs: number | null = null;
  private nextDueUs: number | null = null;
  private dropped = 0;

  setTargetFps(fps: number | null): void {
    const intervalUs = fps === null ? null : Math.round(1_000_000 / fps);
    if (intervalUs !== this.intervalUs) {
      this.intervalUs = intervalUs;
      this.nextDueUs = null; // re-anchor on the next frame
    }
  }

  get droppedCount(): number {
    return this.dropped;
  }

  accept(timestampUs: number): boolean {
    if (this.intervalUs === null) return true;
    if (this.nextDueUs === null || timestampUs - this.nextDueUs > this.intervalUs) {
      this.nextDueUs = timestampUs + this.intervalUs;
      return true;
    }
    if (timestampUs < this.nextDueUs - this.intervalUs / 4) {
      this.dropped++;
      return false;
    }
    this.nextDueUs += this.intervalUs;
    return true;
  }
}

export interface PreprocessStats {
  gateDropped: number;
  scaledFrames: number;
  // Frames drawn upright because they carried a rotation or a flip.
  orientedFrames: number;
}

// A VideoFrame's orientation (WebCodecs `rotation` / `flip`). Not in every
// DOM typing yet, and absent on browsers that predate it: read defensively.
interface FrameOrientation {
  rotation: number;
  flip: boolean;
}

export function frameOrientation(frame: VideoFrame): FrameOrientation {
  const f = frame as VideoFrame & { rotation?: unknown; flip?: unknown };
  const rotation = typeof f.rotation === 'number' ? ((f.rotation % 360) + 360) % 360 : 0;
  return { rotation, flip: f.flip === true };
}

// The size a frame shows at once its orientation is applied. The spec's
// display size has been read both ways (before and after the rotation), so
// it is compared with the frame's pixels, which are always before it: a
// quarter turn whose display size still has the pixels' shape is swapped.
export function uprightSize(frame: VideoFrame): { width: number; height: number } {
  const { rotation } = frameOrientation(frame);
  const width = frame.displayWidth;
  const height = frame.displayHeight;
  if (rotation !== 90 && rotation !== 270) return { width, height };
  const pixels = frame.visibleRect ?? { width: frame.codedWidth, height: frame.codedHeight };
  const pixelsLandscape = pixels.width >= pixels.height;
  const displayLandscape = width >= height;
  return pixelsLandscape === displayLandscape && pixels.width !== pixels.height
    ? { width: height, height: width }
    : { width, height };
}

// Gate + scale (+ upright) stage. process() consumes the input frame (closes it) unless
// it is returned unchanged (passthrough — the common native/native case must
// stay zero-copy). drawImage of a VideoFrame is GPU-backed in Chromium; the
// canvas and context are reused across frames.
export class FramePreprocessor {
  private gate = new FpsGate();
  private resolutionRung: ResolutionRung = 'native';
  private framerateRung: FramerateRung = 'native';
  private canvas: OffscreenCanvas | null = null;
  private ctx: OffscreenCanvasRenderingContext2D | null = null;
  private scaledFrames = 0;
  private orientedFrames = 0;

  setTarget(resolution: ResolutionRung, framerate: FramerateRung): void {
    this.resolutionRung = resolution;
    this.framerateRung = framerate;
  }

  getStats(): PreprocessStats {
    return { gateDropped: this.gate.droppedCount, scaledFrames: this.scaledFrames, orientedFrames: this.orientedFrames };
  }

  // Returns the frame to encode (the input itself, or a scaled replacement
  // with the same timestamp), or null when the fps gate drops it. The input
  // frame is closed unless returned as-is.
  process(frame: VideoFrame): VideoFrame | null {
    this.gate.setTargetFps(this.framerateRung === 'native' ? null : this.framerateRung);

    if (!this.gate.accept(frame.timestamp)) {
      frame.close();
      return null;
    }
    // A frame with a rotation or a flip is drawn upright even at its own
    // size: encoders take the pixels and drop the orientation, so an iPhone's
    // portrait camera (landscape pixels, rotation 90) would reach every
    // viewer on its side. drawImage applies the orientation.
    const { rotation, flip } = frameOrientation(frame);
    const oriented = rotation !== 0 || flip;
    const upright = oriented ? uprightSize(frame) : { width: frame.displayWidth, height: frame.displayHeight };
    const scaledTo = computeTargetSize(upright.width, upright.height, this.resolutionRung);
    if (scaledTo === null && !oriented) return frame;
    const target = scaledTo ?? upright;

    if (!this.canvas || this.canvas.width !== target.width || this.canvas.height !== target.height) {
      this.canvas = new OffscreenCanvas(target.width, target.height);
      this.ctx = this.canvas.getContext('2d', { alpha: false });
      if (!this.ctx) {
        // No 2D context (should not happen in practice): send the frame
        // unscaled rather than killing the broadcast.
        this.canvas = null;
        return frame;
      }
    }
    this.ctx!.drawImage(frame, 0, 0, target.width, target.height);
    const scaled = new VideoFrame(this.canvas, {
      timestamp: frame.timestamp,
      alpha: 'discard',
    });
    frame.close();
    if (scaledTo !== null) this.scaledFrames++;
    if (oriented) this.orientedFrames++;
    return scaled;
  }
}
