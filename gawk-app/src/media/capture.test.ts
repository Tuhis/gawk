// Chromium does not treat getDisplayMedia audio as best-effort — when no
// system-audio source can start (Linux/macOS screen or window shares; only
// Windows/ChromeOS and tab shares have one) it rejects the ENTIRE request with
// NotReadableError "Could not start audio source", video included. Audio may
// annotate a broadcast, never abort it, so the audio-bearing grant falls back
// to a video-only one.
//
// Audio is requested on every broadcast, so the module also remembers a
// refusal for the rest of the page session — that memory is the escape hatch,
// since the video-only retry usually has no transient activation left. Each
// case re-imports the module so it starts with a fresh (unrefused) session.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { areaCaptureConfig, DEFAULT_CAPTURE_CONFIG } from './types';
import { acquireDisplayStream, AREA_NEEDS_SCREEN } from './capture';

const AUDIO_CONFIG = { ...DEFAULT_CAPTURE_CONFIG, audio: true };

async function loadAcquire() {
  vi.resetModules();
  return (await import('./capture')).acquireDisplayStream;
}

function fakeStream(): MediaStream {
  const video = { kind: 'video' } as MediaStreamTrack;
  return {
    getVideoTracks: () => [video],
    getAudioTracks: () => [],
    getTracks: () => [video],
  } as unknown as MediaStream;
}

// DOMException isn't what matters here — the name is (that's all the browser
// gives us to tell "the audio source failed" from "the user said no").
function domError(name: string, message: string): Error {
  const e = new Error(message);
  e.name = name;
  return e;
}

function stubDisplayMedia(impl: (opts: DisplayMediaStreamOptions) => Promise<MediaStream>) {
  const getDisplayMedia = vi.fn(impl);
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });
  return getDisplayMedia;
}

// The platform that has no system-audio source at all: every audio-bearing
// request is refused, every video-only one succeeds.
function stubAudioRefusingPlatform() {
  return stubDisplayMedia(async (opts) => {
    if (opts.audio) throw domError('NotReadableError', 'Could not start audio source');
    return fakeStream();
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('acquireDisplayStream', () => {
  it('falls back to a video-only grant when the browser refuses the audio source', async () => {
    const getDisplayMedia = stubAudioRefusingPlatform();
    const acquireDisplayStream = await loadAcquire();

    const grant = await acquireDisplayStream(AUDIO_CONFIG);

    expect(grant.track).toBeDefined();
    // The flag is what tells the pipeline this is "the browser refused"
    // rather than "the user left the picker's audio box unchecked".
    expect(grant.audioUnavailable).toBe(true);
    expect(getDisplayMedia).toHaveBeenCalledTimes(2);
    expect(getDisplayMedia.mock.calls[1]![0].audio).toBe(false);
  });

  it('never re-prompts when the user cancelled the picker', async () => {
    const getDisplayMedia = stubDisplayMedia(async () => {
      throw domError('NotAllowedError', 'Permission denied');
    });
    const acquireDisplayStream = await loadAcquire();

    await expect(acquireDisplayStream(AUDIO_CONFIG)).rejects.toThrow(/Permission denied/);
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
  });

  it('blames audio, not the retry, when the video-only retry also fails', async () => {
    // The common landing spot in practice: the retry needs its own transient
    // activation, which the seconds spent in the picker have already spent.
    const getDisplayMedia = stubDisplayMedia(async (opts) => {
      if (opts.audio) throw domError('NotReadableError', 'Could not start audio source');
      throw domError('InvalidStateError', 'getDisplayMedia() requires transient activation');
    });
    const acquireDisplayStream = await loadAcquire();

    // The message must carry the original cause AND the way out; the
    // activation error the user never asked for must not be the headline.
    await expect(acquireDisplayStream(AUDIO_CONFIG)).rejects.toThrow(
      /Could not start audio source[\s\S]*Start the broadcast again to continue without audio/,
    );
    expect(getDisplayMedia).toHaveBeenCalledTimes(2);
  });

  it('asks once, without audio, when the caller does not want it', async () => {
    const getDisplayMedia = stubDisplayMedia(async () => fakeStream());
    const acquireDisplayStream = await loadAcquire();

    const grant = await acquireDisplayStream(DEFAULT_CAPTURE_CONFIG);

    expect(grant.audioUnavailable).toBe(false);
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(getDisplayMedia.mock.calls[0]![0].audio).toBe(false);
  });
});

// "Start again" is the only move a broadcaster has on a machine that cannot
// capture system audio — so the second start must not spend its one grant
// re-discovering that.
describe('acquireDisplayStream after an audio refusal (session memory)', () => {
  it('asks for video only on the next start, and still says "unavailable"', async () => {
    const getDisplayMedia = stubAudioRefusingPlatform();
    const acquireDisplayStream = await loadAcquire();

    await acquireDisplayStream(AUDIO_CONFIG);
    getDisplayMedia.mockClear();

    const grant = await acquireDisplayStream(AUDIO_CONFIG);

    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(getDisplayMedia.mock.calls[0]![0].audio).toBe(false);
    // Audio was asked for and cannot be had: the overlay's 'unavailable'
    // state, not the silent 'no audio shared' one.
    expect(grant.audioUnavailable).toBe(true);
  });

  it('remembers even when the video-only retry failed — the failed start is the last one', async () => {
    // The escape hatch: attempt 1 dies (no activation left for the retry),
    // attempt 2 goes straight to video-only and broadcasts.
    let allowVideoOnly = false;
    const getDisplayMedia = stubDisplayMedia(async (opts) => {
      if (opts.audio) throw domError('NotReadableError', 'Could not start audio source');
      if (!allowVideoOnly) {
        throw domError('InvalidStateError', 'getDisplayMedia() requires transient activation');
      }
      return fakeStream();
    });
    const acquireDisplayStream = await loadAcquire();

    await expect(acquireDisplayStream(AUDIO_CONFIG)).rejects.toThrow(/Could not start audio source/);

    // A fresh user gesture: the next start has activation again.
    allowVideoOnly = true;
    getDisplayMedia.mockClear();

    const grant = await acquireDisplayStream(AUDIO_CONFIG);

    expect(grant.track).toBeDefined();
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(getDisplayMedia.mock.calls[0]![0].audio).toBe(false);
    expect(grant.audioUnavailable).toBe(true);
  });

  it('does not leak the refusal across a page load', async () => {
    const first = stubAudioRefusingPlatform();
    const acquireDisplayStream = await loadAcquire();
    await acquireDisplayStream(AUDIO_CONFIG);
    expect(first).toHaveBeenCalledTimes(2);

    // A reload re-evaluates the module — device state changes (a woken
    // output endpoint, a tab share instead of a screen), so audio is worth
    // one more try.
    const reloaded = stubAudioRefusingPlatform();
    const afterReload = await loadAcquire();
    await afterReload(AUDIO_CONFIG);

    expect(reloaded.mock.calls[0]![0].audio).toBeTruthy();
  });
});

// Safari: the screen prompt is opened in the start click (BroadcasterScreen)
// and its grant handed down, so the capture step must consume that grant
// rather than prompt a second time long after the gesture has expired.
describe('startCapture with a pre-acquired grant', () => {
  it('uses the grant and never calls getDisplayMedia', async () => {
    vi.resetModules();
    const { startCapture } = await import('./capture');
    const getDisplayMedia = stubDisplayMedia(async () => fakeStream());
    // The MSTP handle defers the processor to startFrames — no DOM needed.
    vi.stubGlobal('MediaStreamTrackProcessor', function () {});
    const stream = fakeStream();
    const track = stream.getVideoTracks()[0]!;
    const handle = await startCapture(
      DEFAULT_CAPTURE_CONFIG,
      Promise.resolve({ stream, track, audioUnavailable: false }),
    );
    expect(getDisplayMedia).not.toHaveBeenCalled();
    expect(handle.stream).toBe(stream);
    expect(handle.track).toBe(track);
  });
});

describe('MSTP capture pump', () => {
  it('keeps delivering frames after the frame handler throws once', async () => {
    vi.resetModules();
    const { startCapture } = await import('./capture');
    const sources = [0, 1, 2].map(() => ({ close: vi.fn() }));
    vi.stubGlobal(
      'MediaStreamTrackProcessor',
      class {
        readable = new ReadableStream({
          start(c) {
            for (const f of sources) c.enqueue(f);
            c.close();
          },
        });
      },
    );
    vi.stubGlobal(
      'VideoFrame',
      class {
        close = vi.fn();
        constructor(_src: unknown, init: { timestamp: number }) {
          Object.assign(this, init);
        }
      },
    );
    const stream = fakeStream();
    const track = stream.getVideoTracks()[0]!;
    const handle = await startCapture(
      DEFAULT_CAPTURE_CONFIG,
      Promise.resolve({ stream, track, audioUnavailable: false }),
    );
    let calls = 0;
    await handle.startFrames(() => {
      calls++;
      if (calls === 1) throw new Error('encoder refused the frame');
    });
    await vi.waitFor(() => expect(calls).toBe(3));
    expect(sources.every((f) => f.close.mock.calls.length === 1)).toBe(true);
  });
});

// A room plays the call's voices and the other streams in this page, and a
// screen share with system audio would broadcast them back into the room,
// heard twice. Chrome's restrictOwnAudio (Windows and macOS, where system
// audio exists) removes this page's own sound from the capture; it is asked
// for, never required, and only where the browser says it knows it.
describe('acquireDisplayStream and this page’s own sound', () => {
  function stubWithSupported(supported: Record<string, boolean>) {
    const getDisplayMedia = vi.fn(async (_opts: DisplayMediaStreamOptions) => fakeStream());
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia, getSupportedConstraints: () => supported } });
    return getDisplayMedia;
  }

  it('asks Chrome to leave this page’s sound out of the capture', async () => {
    const getDisplayMedia = stubWithSupported({ restrictOwnAudio: true });
    const acquireDisplayStream = await loadAcquire();
    await acquireDisplayStream(AUDIO_CONFIG);
    const audio = getDisplayMedia.mock.calls[0]![0].audio as MediaTrackConstraints & { restrictOwnAudio?: unknown };
    // Ideal, not exact: a browser that cannot honour it still captures.
    expect(audio.restrictOwnAudio).toBe(true);
  });

  it('asks nothing of a browser that does not know the constraint', async () => {
    const getDisplayMedia = stubWithSupported({});
    const acquireDisplayStream = await loadAcquire();
    await acquireDisplayStream(AUDIO_CONFIG);
    const audio = getDisplayMedia.mock.calls[0]![0].audio as MediaTrackConstraints;
    expect('restrictOwnAudio' in audio).toBe(false);
  });
});

// Owner probe on an iPhone (iOS 18.7, Safari, 2026-12-07, #/debug/camera):
// held upright, the camera's <video> is portrait while `new VideoFrame(video)`
// is the landscape sensor picture with no `rotation` (VideoFrame has no such
// member there), so the face reached every viewer on its side. The <video>
// drawn into a 2D canvas is upright, and a VideoFrame made from that canvas
// is upright and not black. Held sideways, the two agree.
describe('the <video> path draws a frame upright when the frame does not say it is turned', () => {
  it('needsUprightFromVideo: only a quarter turn the frame does not report', async () => {
    const { needsUprightFromVideo } = await import('./capture');
    const frame = (w: number, h: number, extra: Record<string, unknown> = {}) =>
      ({ visibleRect: { x: 0, y: 0, width: w, height: h }, codedWidth: w, codedHeight: h, ...extra }) as unknown as VideoFrame;
    // iPhone upright: portrait <video>, landscape frame, no rotation member.
    expect(needsUprightFromVideo(720, 1280, frame(1280, 720))).toBe(true);
    // Held sideways, or a desktop camera, or a screen: the shapes agree.
    expect(needsUprightFromVideo(1280, 720, frame(1280, 720))).toBe(false);
    expect(needsUprightFromVideo(720, 1280, frame(720, 1280))).toBe(false);
    // A frame that reports its rotation is FramePreprocessor's to draw.
    expect(needsUprightFromVideo(720, 1280, frame(1280, 720, { rotation: 90 }))).toBe(false);
    // A square picture, or a <video> that has no size yet, says nothing.
    expect(needsUprightFromVideo(720, 720, frame(1280, 720))).toBe(false);
    expect(needsUprightFromVideo(0, 0, frame(1280, 720))).toBe(false);
  });

  it('hands out a frame drawn from the <video> at its own size, and closes the sideways one', async () => {
    vi.resetModules();
    const made: { src: unknown; closed: boolean }[] = [];
    class FakeVideoFrame {
      visibleRect: { x: number; y: number; width: number; height: number };
      codedWidth: number;
      codedHeight: number;
      displayWidth: number;
      displayHeight: number;
      timestamp: number;
      closed = false;
      src: unknown;
      constructor(src: unknown, init: { timestamp: number }) {
        this.src = src;
        const fromCanvas = src instanceof FakeCanvas;
        const w = fromCanvas ? (src as FakeCanvas).width : 1280;
        const h = fromCanvas ? (src as FakeCanvas).height : 720;
        this.visibleRect = { x: 0, y: 0, width: w, height: h };
        this.codedWidth = this.displayWidth = w;
        this.codedHeight = this.displayHeight = h;
        this.timestamp = init.timestamp;
        made.push(this);
      }
      close() {
        this.closed = true;
      }
    }
    const draws: unknown[][] = [];
    class FakeCanvas {
      width: number;
      height: number;
      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
      }
      getContext() {
        return { drawImage: (...a: unknown[]) => draws.push(a) };
      }
    }
    vi.stubGlobal('VideoFrame', FakeVideoFrame);
    vi.stubGlobal('OffscreenCanvas', FakeCanvas);
    let tick: ((now: number, meta: { presentationTime: number }) => void) | null = null;
    const video = {
      videoWidth: 720,
      videoHeight: 1280,
      play: async () => {},
      requestVideoFrameCallback: (cb: typeof tick) => {
        tick = cb;
        return 1;
      },
      cancelVideoFrameCallback: () => {},
      srcObject: null as unknown,
      muted: false,
      playsInline: false,
    };
    vi.stubGlobal('document', { createElement: () => video });
    const { startCapture } = await import('./capture');
    const stream = { getTracks: () => [] } as unknown as MediaStream;
    const handle = await startCapture(DEFAULT_CAPTURE_CONFIG, Promise.resolve({ stream, track: {} as MediaStreamTrack, audioUnavailable: false }));
    const got: FakeVideoFrame[] = [];
    await handle.startFrames((f) => got.push(f as unknown as FakeVideoFrame));

    tick!(0, { presentationTime: 1000 });
    expect(got).toHaveLength(1);
    expect(got[0].src).toBeInstanceOf(FakeCanvas);
    expect([got[0].displayWidth, got[0].displayHeight]).toEqual([720, 1280]);
    expect(got[0].timestamp).toBe(1_000_000);
    expect(draws).toEqual([[video, 0, 0, 720, 1280]]);
    // The sideways frame from the <video> is closed, not handed out.
    const sideways = made.find((m) => m.src === video)!;
    expect(sideways.closed).toBe(true);

    // Turned sideways: the <video> is landscape too, the frame passes as is.
    video.videoWidth = 1280;
    video.videoHeight = 720;
    tick!(0, { presentationTime: 1033 });
    expect(got).toHaveLength(2);
    expect(got[1].src).toBe(video);
    expect(draws).toHaveLength(1);
    handle.stop();
  });
});

// R102 (docs/105 OD4, D3).
describe('acquireDisplayStream for part of a screen', () => {
  const config = areaCaptureConfig({ ...DEFAULT_CAPTURE_CONFIG });
  const picked = (displaySurface?: string) => {
    const track = { getSettings: () => ({ displaySurface }), stop: vi.fn() };
    const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
    return { track, stream: stream as unknown as MediaStream };
  };

  it('asks for a screen at its own size', async () => {
    const getDisplayMedia = stubDisplayMedia(async () => picked('monitor').stream);
    await acquireDisplayStream(config);
    const video = getDisplayMedia.mock.calls[0]![0].video as MediaTrackConstraints & { displaySurface?: string };
    expect(video.displaySurface).toBe('monitor');
    expect((video.width as ConstrainULongRange).max).toBeGreaterThanOrEqual(7680);
  });

  it.each(['window', 'browser'])('refuses a %s and releases it', async (surface) => {
    const { track, stream } = picked(surface);
    stubDisplayMedia(async () => stream);
    await expect(acquireDisplayStream(config)).rejects.toThrow(AREA_NEEDS_SCREEN);
    expect(track.stop).toHaveBeenCalled();
  });

  it('lets a pick through where the browser does not say what it is', async () => {
    stubDisplayMedia(async () => picked(undefined).stream);
    await expect(acquireDisplayStream(config)).resolves.toBeTruthy();
  });
});
