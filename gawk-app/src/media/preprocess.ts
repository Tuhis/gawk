// Pre-encode frame preprocessing for the ladder: framerate gating
// (timestamp-based dropping) and resolution scaling (OffscreenCanvas).
// Runs between capture and encoder; capture always stays at native, and the
// native framerate rung is never gated.

import type { PixelRect, Size } from './area';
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

  // The next frame is taken whatever its time, and the schedule starts there.
  reanchor(): void {
    this.nextDueUs = null;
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

// How an area is cut (docs/105 PA0). 'copy' draws it on a canvas. 'direct'
// hands the encoder the captured frame with a smaller `visibleRect`, which
// copies nothing and sends the whole screen if the encoder ignores it.
export type AreaCrop = 'copy' | 'direct';

// `area` of a frame without a copy, or null when that can't be exact: the
// frame is scaled or turned for display, a plane has no pixel at that corner,
// or the browser refuses. `shown`: the size to present it at, for an encoder
// that is to scale it.
export function cropDirect(frame: VideoFrame, area: PixelRect, shown: Size = area): VideoFrame | null {
  const { rotation, flip } = frameOrientation(frame);
  const visible = frame.visibleRect;
  if (rotation !== 0 || flip || !visible) return null;
  if (visible.width !== frame.displayWidth || visible.height !== frame.displayHeight) return null;
  const x = visible.x + area.x;
  const y = visible.y + area.y;
  if ([x, y, area.width, area.height].some((n) => n % 2 !== 0)) return null;
  if (area.x + area.width > visible.width || area.y + area.height > visible.height) return null;
  let out: VideoFrame;
  try {
    out = new VideoFrame(frame, {
      timestamp: frame.timestamp,
      visibleRect: { x, y, width: area.width, height: area.height },
      displayWidth: shown.width,
      displayHeight: shown.height,
    });
  } catch {
    return null;
  }
  const got = out.visibleRect;
  if (got?.x === x && got.y === y && got.width === area.width && got.height === area.height) return out;
  out.close();
  return null;
}

export interface PreprocessStats {
  gateDropped: number;
  scaledFrames: number;
  // Frames drawn upright because they carried a rotation or a flip.
  orientedFrames: number;
  // Areas cut without a copy.
  directCrops: number;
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

export interface ProcessOptions {
  // R102 (docs/105 D3): the part of the frame to send, in its upright display
  // pixels. Cut first, scaled after. Absent: the whole frame.
  area?: PixelRect | null;
  // Take this frame whatever the fps gate says.
  force?: boolean;
}

interface Surface {
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
}

// `current` when it has this size, else a new canvas; null without a 2D
// context (should not happen in practice).
function surfaceOf(current: Surface | null, width: number, height: number): Surface | null {
  if (current && current.canvas.width === width && current.canvas.height === height) return current;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false });
  return ctx ? { canvas, ctx } : null;
}

// Gate + crop + scale (+ upright) stage. process() consumes the input frame (closes it) unless
// it is returned unchanged (passthrough — the common native/native case must
// stay zero-copy). drawImage of a VideoFrame is GPU-backed in Chromium; the
// canvas and context are reused across frames.
export class FramePreprocessor {
  private gate = new FpsGate();
  private resolutionRung: ResolutionRung = 'native';
  private framerateRung: FramerateRung = 'native';
  private output: Surface | null = null;
  private crop: Surface | null = null;
  private scaledFrames = 0;
  private orientedFrames = 0;
  private directCrops = 0;
  private readonly areaCrop: AreaCrop;

  constructor(areaCrop: AreaCrop = 'copy') {
    this.areaCrop = areaCrop;
  }

  setTarget(resolution: ResolutionRung, framerate: FramerateRung): void {
    this.resolutionRung = resolution;
    this.framerateRung = framerate;
  }

  getStats(): PreprocessStats {
    return {
      gateDropped: this.gate.droppedCount,
      scaledFrames: this.scaledFrames,
      orientedFrames: this.orientedFrames,
      directCrops: this.directCrops,
    };
  }

  // Returns the frame to encode (the input itself, or a replacement with the
  // same timestamp), or null when it is dropped: by the fps gate, or because
  // an area could not be cut out. The input frame is closed unless returned
  // as-is.
  process(frame: VideoFrame, { area = null, force = false }: ProcessOptions = {}): VideoFrame | null {
    this.gate.setTargetFps(this.framerateRung === 'native' ? null : this.framerateRung);
    if (force) this.gate.reanchor();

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
    const source = area ?? upright;
    const scaledTo = computeTargetSize(source.width, source.height, this.resolutionRung);
    if (!area && scaledTo === null && !oriented) return frame;
    const target = scaledTo ?? source;

    if (area && scaledTo === null && this.areaCrop === 'direct') {
      const cut = cropDirect(frame, area);
      if (cut) {
        frame.close();
        this.directCrops++;
        return cut;
      }
    }

    let image: VideoFrame | OffscreenCanvas = frame;
    if (area) {
      // Cut at 1:1 first, on its own canvas: a scaling draw with a source
      // rectangle blends the pixels just outside it into the edge (the canvas
      // spec allows it), and nothing outside the area may be sent. The
      // default until hardware encoders have been seen to honour the crop
      // without a copy (AreaCrop, docs/105 PA0).
      this.crop = surfaceOf(this.crop, area.width, area.height);
      if (!this.crop) {
        frame.close();
        return null;
      }
      this.crop.ctx.imageSmoothingEnabled = false;
      this.crop.ctx.drawImage(frame, area.x, area.y, area.width, area.height, 0, 0, area.width, area.height);
      image = this.crop.canvas;
    }
    if (!area || scaledTo !== null) {
      this.output = surfaceOf(this.output, target.width, target.height);
      if (!this.output) {
        // Send the frame unscaled rather than killing the broadcast; an area
        // goes out unscaled, never uncut.
        if (!area) return frame;
      } else {
        this.output.ctx.drawImage(image, 0, 0, target.width, target.height);
        image = this.output.canvas;
      }
    }
    const out = new VideoFrame(image, { timestamp: frame.timestamp, alpha: 'discard' });
    frame.close();
    if (scaledTo !== null) this.scaledFrames++;
    if (oriented) this.orientedFrames++;
    return out;
  }
}
