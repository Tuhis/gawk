import { describe, expect, it } from 'vitest';

import { FpsGate } from './preprocess';

const US = 1_000_000;

// Feed `count` frames at `fps` starting at `startUs`, return accepted timestamps.
function run(gate: FpsGate, fps: number, count: number, startUs = 0): number[] {
  const accepted: number[] = [];
  for (let i = 0; i < count; i++) {
    const ts = Math.round(startUs + (i * US) / fps);
    if (gate.accept(ts)) accepted.push(ts);
  }
  return accepted;
}

describe('FpsGate', () => {
  it('passes everything through with no target (native rung)', () => {
    const gate = new FpsGate();
    expect(run(gate, 60, 120)).toHaveLength(120);
    expect(gate.droppedCount).toBe(0);
  });

  it('halves 60 fps input to 30 fps', () => {
    const gate = new FpsGate();
    gate.setTargetFps(30);
    const accepted = run(gate, 60, 120); // 2 seconds
    // 2s at 30 fps = 60 frames (± the anchor frame).
    expect(accepted.length).toBeGreaterThanOrEqual(59);
    expect(accepted.length).toBeLessThanOrEqual(61);
    expect(gate.droppedCount).toBe(120 - accepted.length);
  });

  it('decimates 60 fps input to 5 fps', () => {
    const gate = new FpsGate();
    gate.setTargetFps(5);
    const accepted = run(gate, 60, 600); // 10 seconds
    expect(accepted.length).toBeGreaterThanOrEqual(49);
    expect(accepted.length).toBeLessThanOrEqual(51);
  });

  it('holds the target cadence under input jitter', () => {
    const gate = new FpsGate();
    gate.setTargetFps(30);
    let accepted = 0;
    // 60 fps with ±4ms jitter, deterministic pattern.
    for (let i = 0; i < 600; i++) {
      const jitter = (i % 3 - 1) * 4000;
      if (gate.accept(Math.round((i * US) / 60) + jitter)) accepted++;
    }
    // 10 seconds at 30 fps, generous tolerance for jitter effects.
    expect(accepted).toBeGreaterThanOrEqual(280);
    expect(accepted).toBeLessThanOrEqual(320);
  });

  it('accepts everything when input is already at or below the target', () => {
    const gate = new FpsGate();
    gate.setTargetFps(60);
    expect(run(gate, 30, 60)).toHaveLength(60);
    expect(gate.droppedCount).toBe(0);
  });

  // Capture timestamps carry event-loop jitter; a source at (or just under)
  // the target must not lose frames to it.
  it.each([
    [59.94, 60, 1000],
    [58, 60, 2000],
    [29.97, 30, 2000],
  ])('keeps a jittery %s fps source whole at a %s fps target', (sourceFps, target, jitterUs) => {
    const gate = new FpsGate();
    gate.setTargetFps(target);
    const frames = 6000;
    let accepted = 0;
    for (let i = 0; i < frames; i++) {
      const jitter = ((i * 7) % 5 - 2) * (jitterUs / 2);
      if (gate.accept(Math.round((i * US) / sourceFps) + jitter)) accepted++;
    }
    expect(accepted / frames).toBeGreaterThan(0.99);
  });

  it('never exceeds the target rate from a faster source', () => {
    const gate = new FpsGate();
    gate.setTargetFps(60);
    const accepted = run(gate, 144, 1440); // 10 seconds
    expect(accepted.length).toBeGreaterThanOrEqual(599);
    expect(accepted.length).toBeLessThanOrEqual(601);
  });

  it('re-anchors after a capture stall instead of bursting to catch up', () => {
    const gate = new FpsGate();
    gate.setTargetFps(30);
    run(gate, 60, 60); // 1s of steady input
    // 5-second stall, then steady 60 fps resumes.
    const resumed = run(gate, 60, 60, 6 * US);
    // The first resumed frame is accepted immediately (re-anchor)…
    expect(resumed[0]).toBe(6 * US);
    // …and the resumed second still gates to ~30 fps, not a catch-up burst.
    expect(resumed.length).toBeGreaterThanOrEqual(29);
    expect(resumed.length).toBeLessThanOrEqual(31);
  });

  it('re-anchors when the target changes mid-stream', () => {
    const gate = new FpsGate();
    gate.setTargetFps(5);
    run(gate, 60, 60); // 1s at 5 fps cadence
    gate.setTargetFps(30);
    const after = run(gate, 60, 60, 1 * US);
    expect(after.length).toBeGreaterThanOrEqual(29);
    expect(after.length).toBeLessThanOrEqual(31);
  });

  it('clearing the target restores passthrough', () => {
    const gate = new FpsGate();
    gate.setTargetFps(5);
    run(gate, 60, 60);
    gate.setTargetFps(null);
    expect(run(gate, 60, 60, 1 * US)).toHaveLength(60);
  });
});

import { FramePreprocessor } from './preprocess';
import { vi, afterEach, beforeEach } from 'vitest';

class MockVideoFrame {
  timestamp: number;
  displayWidth: number;
  displayHeight: number;
  closed = false;

  constructor(source: any, init?: any) {
    this.timestamp = init?.timestamp ?? 0;
    if (source instanceof MockVideoFrame) {
      this.displayWidth = source.displayWidth;
      this.displayHeight = source.displayHeight;
    } else {
      this.displayWidth = source.width ?? source.displayWidth ?? 0;
      this.displayHeight = source.height ?? source.displayHeight ?? 0;
    }
  }

  close() {
    this.closed = true;
  }
}

class MockOffscreenCanvas {
  width: number;
  height: number;
  constructor(w: number, h: number) {
    this.width = w;
    this.height = h;
  }
  getContext() {
    return {
      drawImage: () => {}
    };
  }
}

describe('FramePreprocessor', () => {
  beforeEach(() => {
    vi.stubGlobal('VideoFrame', MockVideoFrame);
    vi.stubGlobal('OffscreenCanvas', MockOffscreenCanvas);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('passes frames through without capping when no cap is set', () => {
    const preprocessor = new FramePreprocessor();
    preprocessor.setTarget('native', 60);

    const frame = new MockVideoFrame({ displayWidth: 1920, displayHeight: 1080 }) as unknown as VideoFrame;
    const result = preprocessor.process(frame);

    expect(result).toBe(frame);
    expect((frame as any).closed).toBe(false);
  });

  it('does not gate the native framerate rung', () => {
    const preprocessor = new FramePreprocessor();
    preprocessor.setTarget('native', 'native');
    let passed = 0;
    for (let i = 0; i < 60; i++) {
      const frame = new MockVideoFrame({ displayWidth: 1920, displayHeight: 1080 }) as unknown as VideoFrame;
      (frame as any).timestamp = Math.round((i * 1000000) / 60);
      if (preprocessor.process(frame)) passed++;
    }
    expect(passed).toBe(60);
  });

  it('drops frames according to the target framerate', () => {
    const preprocessor = new FramePreprocessor();
    preprocessor.setTarget('native', 30);

    // Feed 60fps frames (16.6ms interval)
    const results: any[] = [];
    for (let i = 0; i < 10; i++) {
      const ts = Math.round((i * 1000000) / 60);
      const frame = new MockVideoFrame({ displayWidth: 1920, displayHeight: 1080 }) as unknown as VideoFrame;
      (frame as any).timestamp = ts;
      const res = preprocessor.process(frame);
      if (res) {
        results.push(res);
      } else {
        expect((frame as any).closed).toBe(true);
      }
    }
    expect(results.length).toBe(5);
  });

  // iPhone Safari delivers a portrait camera as landscape pixels with
  // rotation 90 in the frame's metadata. An encoder takes the pixels and
  // drops the metadata, so the frame is drawn upright first.
  describe('an oriented frame (rotation or flip)', () => {
    let draws: unknown[][];
    beforeEach(() => {
      draws = [];
      class DrawingCanvas extends MockOffscreenCanvas {
        getContext() {
          return { drawImage: (...args: unknown[]) => draws.push(args) };
        }
      }
      vi.stubGlobal('OffscreenCanvas', DrawingCanvas);
    });

    function oriented(
      display: [number, number],
      coded: [number, number],
      orientation: { rotation?: number; flip?: boolean },
    ): VideoFrame {
      const frame = new MockVideoFrame({ displayWidth: display[0], displayHeight: display[1] }) as any;
      frame.codedWidth = coded[0];
      frame.codedHeight = coded[1];
      frame.visibleRect = { x: 0, y: 0, width: coded[0], height: coded[1] };
      frame.rotation = orientation.rotation ?? 0;
      frame.flip = orientation.flip ?? false;
      return frame as VideoFrame;
    }

    it.each([
      ['display size before rotation', [1280, 720]],
      ['display size after rotation', [720, 1280]],
    ] as const)('draws a rotation-90 frame upright at the camera rung (%s)', (_label, display) => {
      const pre = new FramePreprocessor();
      pre.setTarget(720, 30);
      const frame = oriented([display[0], display[1]], [1280, 720], { rotation: 90 });
      const out = pre.process(frame);
      expect(out).not.toBe(frame);
      expect(out!.displayWidth).toBe(720);
      expect(out!.displayHeight).toBe(1280);
      expect(draws).toEqual([[frame, 0, 0, 720, 1280]]);
      expect((frame as any).closed).toBe(true);
      expect(pre.getStats().orientedFrames).toBe(1);
    });

    it('scales a rotated frame larger than the rung along its upright axes', () => {
      const pre = new FramePreprocessor();
      pre.setTarget(720, 'native');
      const frame = oriented([1920, 1080], [1920, 1080], { rotation: 270 });
      const out = pre.process(frame);
      expect(out!.displayWidth).toBe(720);
      expect(out!.displayHeight).toBe(1280);
    });

    it('keeps the size of a rotation-180 or flipped frame and still draws it', () => {
      for (const o of [{ rotation: 180 }, { flip: true }]) {
        draws = [];
        const pre = new FramePreprocessor();
        pre.setTarget('native', 'native');
        const frame = oriented([1280, 720], [1280, 720], o);
        const out = pre.process(frame);
        expect(out).not.toBe(frame);
        expect([out!.displayWidth, out!.displayHeight]).toEqual([1280, 720]);
        expect(draws).toHaveLength(1);
      }
    });

    it('passes an unrotated frame through untouched', () => {
      const pre = new FramePreprocessor();
      pre.setTarget(720, 'native');
      const frame = oriented([1280, 720], [1280, 720], { rotation: 0, flip: false });
      expect(pre.process(frame)).toBe(frame);
      expect(draws).toHaveLength(0);
    });
  });

  // R102 (docs/105 D3): cut from unscaled pixels first, then scale.
  describe('an area', () => {
    let draws: Array<{ to: number; args: unknown[] }>;
    let context = true;
    beforeEach(() => {
      draws = [];
      context = true;
      vi.stubGlobal(
        'OffscreenCanvas',
        class extends MockOffscreenCanvas {
          getContext() {
            const to = this.width;
            return (context ? { drawImage: (...args: unknown[]) => draws.push({ to, args }) } : null) as any;
          }
        },
      );
    });
    const wide = () => new MockVideoFrame({ displayWidth: 5120, displayHeight: 1440 }) as unknown as VideoFrame;
    const area = { x: 1280, y: 0, width: 2560, height: 1440 };

    it('is cut at its own size, then scaled from the cut alone', () => {
      const pre = new FramePreprocessor();
      pre.setTarget(1080, 'native');
      const frame = wide();
      const out = pre.process(frame, { area })!;
      expect([out.displayWidth, out.displayHeight]).toEqual([1920, 1080]);
      expect(draws[0]).toEqual({ to: 2560, args: [frame, 1280, 0, 2560, 1440, 0, 0, 2560, 1440] });
      expect(draws[1].to).toBe(1920);
      expect(draws[1].args[0]).not.toBe(frame);
      expect((frame as any).closed).toBe(true);
    });

    it('is only cut when nothing needs scaling', () => {
      const pre = new FramePreprocessor();
      const out = pre.process(wide(), { area })!;
      expect([out.displayWidth, out.displayHeight]).toEqual([2560, 1440]);
      expect(draws).toHaveLength(1);
    });

    describe('without a copy', () => {
      class CropFrame extends MockVideoFrame {
        visibleRect: any;
        constructor(source: any, init: any = {}) {
          super(source, init);
          this.visibleRect = init.visibleRect ?? source.visibleRect ?? { x: 0, y: 0, width: this.displayWidth, height: this.displayHeight };
          this.displayWidth = init.displayWidth ?? this.displayWidth;
          this.displayHeight = init.displayHeight ?? this.displayHeight;
        }
      }
      const screen = (init = {}) =>
        new CropFrame({ displayWidth: 5120, displayHeight: 1440 }, { timestamp: 7, ...init }) as unknown as VideoFrame;
      beforeEach(() => vi.stubGlobal('VideoFrame', CropFrame));

      it('hands on the captured frame, cropped', () => {
        const pre = new FramePreprocessor('direct');
        const frame = screen();
        const out = pre.process(frame, { area })!;
        expect(out.visibleRect).toEqual(area);
        expect([out.displayWidth, out.displayHeight, out.timestamp]).toEqual([2560, 1440, 7]);
        expect(draws).toHaveLength(0);
        expect((frame as any).closed).toBe(true);
        expect(pre.getStats().directCrops).toBe(1);
      });

      it('counts from the corner of what the capture shows', () => {
        const out = new FramePreprocessor('direct').process(screen({ visibleRect: { x: 0, y: 8, width: 5120, height: 1440 } }), { area })!;
        expect(out.visibleRect).toEqual({ ...area, y: 8 });
      });

      it.each([
        ['the area is scaled', 1080, {}, area],
        ['the frame is shown at another size', 'native', { displayWidth: 5120, visibleRect: { x: 0, y: 0, width: 2560, height: 720 } }, area],
        ['the corner is odd', 'native', { visibleRect: { x: 1, y: 0, width: 5120, height: 1440 } }, area],
      ] as const)('copies when %s', (_, rung, init, part) => {
        const pre = new FramePreprocessor('direct');
        pre.setTarget(rung, 'native');
        expect(pre.process(screen(init), { area: part })).not.toBeNull();
        expect(draws.length).toBeGreaterThan(0);
        expect(pre.getStats().directCrops).toBe(0);
      });

      it('copies when the browser keeps another crop than the one asked for', () => {
        vi.stubGlobal(
          'VideoFrame',
          class extends CropFrame {
            constructor(source: any, init: any = {}) {
              super(source, { ...init, visibleRect: undefined });
            }
          },
        );
        const pre = new FramePreprocessor('direct');
        expect(pre.process(screen(), { area })).not.toBeNull();
        expect(draws).toHaveLength(1);
      });

      it('is never used unless asked for', () => {
        new FramePreprocessor().process(screen(), { area });
        expect(draws).toHaveLength(1);
      });
    });

    it('sends nothing, never the whole frame, when it cannot be cut', () => {
      context = false;
      const frame = wide();
      expect(new FramePreprocessor().process(frame, { area })).toBeNull();
      expect((frame as any).closed).toBe(true);
    });
  });
});
