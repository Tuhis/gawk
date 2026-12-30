// @vitest-environment jsdom
//
// The merger's own rules, over fakes: jsdom has no canvas or codecs. The real
// pipeline is `#/debug/merge` and a room on an iPhone (docs/27 "Rooms").

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { encoders, drawn, presenter } = vi.hoisted(() => ({
  encoders: [] as { state: string; keys: boolean[]; answer: boolean }[],
  drawn: [] as unknown[],
  presenter: { failed: false, disposed: 0 },
}));

vi.mock('../../viewer/msePresentation', () => ({
  getMediaSourceCtor: () => null,
  probeMsePresentation: () => ({ supported: false }),
  MsePresenter: class {
    attach() {}
    pushSegment() {}
    getStats() {
      return { failed: presenter.failed };
    }
    dispose() {
      presenter.disposed++;
    }
  },
}));
vi.mock('../../../transport/fmp4-muxer', () => ({
  Fmp4Muxer: class {
    push() {
      return [];
    }
  },
}));

import { h264EncoderConfig, StreamMerger } from './streamMerger';

let hidden = false;
let answering = true;
const frame = () => ({ displayWidth: 1920, displayHeight: 1080, close: vi.fn() });
const asFrame = (f: ReturnType<typeof frame>) => f as unknown as VideoFrame;
const live: StreamMerger[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  encoders.length = 0;
  drawn.length = 0;
  presenter.failed = false;
  presenter.disposed = 0;
  hidden = false;
  answering = true;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext() {
        return {
          fillRect() {},
          fillText() {},
          measureText: () => ({ width: 50 }),
          drawImage: (p: unknown) => drawn.push(p),
        };
      }
    },
  );
  vi.stubGlobal(
    'VideoFrame',
    class {
      timestamp: number;
      constructor(_c: unknown, init: { timestamp: number }) {
        this.timestamp = init.timestamp;
      }
      close() {}
    },
  );
  vi.stubGlobal(
    'VideoEncoder',
    class {
      static isConfigSupported = async () => ({ supported: true });
      state = 'configured';
      keys: boolean[] = [];
      answer = true;
      out: (chunk: unknown) => void;
      constructor(init: { output: (chunk: unknown) => void }) {
        this.out = init.output;
        encoders.push(this);
      }
      configure() {}
      encode(f: { timestamp: number }, o: { keyFrame: boolean }) {
        this.keys.push(o.keyFrame);
        if (answering) this.out({ type: o.keyFrame ? 'key' : 'delta', timestamp: f.timestamp, byteLength: 1, copyTo() {} });
      }
      close() {
        this.state = 'closed';
      }
    },
  );
});
afterEach(() => {
  for (const m of live.splice(0)) m.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (document as { visibilityState?: unknown }).visibilityState;
});

async function start() {
  const onFail = vi.fn();
  const video = document.createElement('video');
  const merger = new StreamMerger(video, onFail);
  live.push(merger);
  merger.setSources([
    { id: 'a', label: 'a' },
    { id: 'b', label: 'b' },
  ]);
  await vi.advanceTimersByTimeAsync(10);
  return { merger, onFail, video };
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('h264EncoderConfig', () => {
  it('asks for a level that carries the rate', async () => {
    const size = { width: 1920, height: 1080, bitrate: 1 };
    expect((await h264EncoderConfig({ ...size, framerate: 30 })).codec).toBe('avc1.640028');
    expect((await h264EncoderConfig({ ...size, framerate: 60 })).codec).toBe('avc1.64002A');
  });
});

describe('StreamMerger', () => {
  it('encodes nothing before a picture, one a second once loaded, and 30 in the player', async () => {
    const { merger, video } = await start();
    await wait(1000);
    expect(encoders[0].keys).toHaveLength(0);
    merger.setFrame('a', asFrame(frame()));
    // Quicker until the video has loaded.
    await wait(1000);
    expect(encoders[0].keys.length).toBeGreaterThanOrEqual(4);
    Object.defineProperty(video, 'readyState', { get: () => 1 });
    await wait(1000);
    const primed = encoders[0].keys.length;
    await wait(5000);
    const idle = encoders[0].keys.length;
    expect(idle - primed).toBe(5);
    // Each stands alone, so playback can start at any.
    expect(encoders[0].keys.every(Boolean)).toBe(true);
    merger.setActive(true);
    await wait(3000);
    const full = encoders[0].keys.slice(idle);
    expect(full.length).toBeGreaterThanOrEqual(86);
    expect(full.filter(Boolean).length).toBeLessThanOrEqual(3);
  });

  it('keeps drawing the last picture of a still stream, and closes replaced ones', async () => {
    const { merger } = await start();
    const [a1, a2, b] = [frame(), frame(), frame()];
    merger.setFrame('a', asFrame(a1));
    merger.setFrame('a', asFrame(a2));
    merger.setFrame('b', asFrame(b));
    expect(a1.close).toHaveBeenCalled();
    await wait(1000);
    expect(drawn.slice(-2)).toEqual([a2, b]);
    merger.setSources([{ id: 'a', label: 'a' }]);
    expect(b.close).toHaveBeenCalled();
    const late = frame();
    merger.setFrame('b', asFrame(late));
    expect(late.close).toHaveBeenCalled();
    merger.dispose();
    expect(a2.close).toHaveBeenCalled();
  });

  it('gives up on an encoder that stops answering, once', async () => {
    const { merger, onFail } = await start();
    answering = false;
    merger.setFrame('a', asFrame(frame()));
    await wait(2500);
    expect(onFail).not.toHaveBeenCalled();
    await wait(2000);
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(presenter.disposed).toBe(1);
    expect(encoders[0].state).toBe('closed');
  });

  it('gives up when the player refuses the picture', async () => {
    const { onFail } = await start();
    presenter.failed = true;
    await wait(300);
    expect(onFail).toHaveBeenCalledTimes(1);
  });

  it('a hidden page closes the encoder without counting it as a failure, and a shown one starts another', async () => {
    const { merger, onFail } = await start();
    merger.setFrame('a', asFrame(frame()));
    await wait(500);
    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(encoders[0].state).toBe('closed');
    await wait(10_000);
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await wait(500);
    expect(onFail).not.toHaveBeenCalled();
    expect(encoders).toHaveLength(2);
    expect(encoders[1].keys[0]).toBe(true);
  });
});
