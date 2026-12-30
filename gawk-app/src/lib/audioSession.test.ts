import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomAudioMixer } from '../features/room/roomAudio';
import { realCaptureDeps } from '../features/room/voice/voiceCapture';
import { AudioSink } from '../features/viewer/audioSink';

// Safari's navigator.audioSession: 'auto' lets an iPhone's silent mode mute
// Web Audio, 'playback' does not, and 'playback' ends a live microphone.
let session: { type: string };
let getUserMedia: ReturnType<typeof vi.fn>;

class FakeTrack extends EventTarget {
  stop = vi.fn();
}
function micStream(track = new FakeTrack()) {
  return { track, stream: { getTracks: () => [track], getAudioTracks: () => [track] } };
}

beforeEach(() => {
  session = { type: 'auto' };
  getUserMedia = vi.fn();
  vi.stubGlobal('navigator', { audioSession: session, mediaDevices: { getUserMedia } });
  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'running';
      sampleRate = 48_000;
      destination = {};
      audioWorklet = { addModule: () => Promise.resolve() };
      createGain = () => ({ gain: { value: 1 }, connect() {}, disconnect() {} });
      close = () => Promise.resolve();
    },
  );
  vi.stubGlobal(
    'AudioWorkletNode',
    class {
      port = { postMessage() {}, onmessage: null };
      connect() {}
      disconnect() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

const openMic = () => realCaptureDeps().getUserMedia({ audio: true, video: false });

describe('the iPhone audio session', () => {
  it('plays a room in silent mode until the room is closed', () => {
    const mixer = new RoomAudioMixer();
    expect(session.type).toBe('auto');
    mixer.output();
    expect(session.type).toBe('playback');
    mixer.dispose();
    expect(session.type).toBe('auto');
  });

  it('plays a single stream in silent mode until the viewer leaves', async () => {
    const sink = new AudioSink({});
    await sink.start(48_000);
    expect(session.type).toBe('playback');
    sink.dispose();
    expect(session.type).toBe('auto');
  });

  it('lets go when the sound cannot start', async () => {
    vi.stubGlobal(
      'AudioWorkletNode',
      class {
        constructor() {
          throw new Error('no worklet');
        }
      },
    );
    const sink = new AudioSink({});
    await expect(sink.start(48_000)).rejects.toThrow('no worklet');
    expect(session.type).toBe('auto');
  });

  it("leaves a room's session to the room when one tile closes", async () => {
    const mixer = new RoomAudioMixer();
    const sink = new AudioSink({}, undefined, { output: mixer.output()! });
    await sink.start(48_000);
    sink.dispose();
    expect(session.type).toBe('playback');
    mixer.dispose();
  });

  it('steps back before the microphone opens and returns once it stops', async () => {
    const mixer = new RoomAudioMixer();
    mixer.output();
    const { track, stream } = micStream();
    const stop = track.stop;
    getUserMedia.mockImplementation(() => {
      expect(session.type).toBe('auto');
      return Promise.resolve(stream);
    });
    await openMic();
    expect(session.type).toBe('auto');
    track.stop();
    expect(stop).toHaveBeenCalledOnce();
    expect(session.type).toBe('playback');
    mixer.dispose();
  });

  it('keeps an open microphone when a stream starts', async () => {
    const { track, stream } = micStream();
    getUserMedia.mockResolvedValue(stream);
    await openMic();
    const mixer = new RoomAudioMixer();
    mixer.output();
    expect(session.type).toBe('auto');
    track.dispatchEvent(new Event('ended')); // unplugged
    expect(session.type).toBe('playback');
    mixer.dispose();
  });

  it('waits for the last microphone', async () => {
    const mixer = new RoomAudioMixer();
    mixer.output();
    const a = micStream();
    const b = micStream();
    getUserMedia.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream);
    await openMic();
    await openMic();
    a.track.stop();
    a.track.stop(); // stopping twice counts once
    expect(session.type).toBe('auto');
    b.track.stop();
    expect(session.type).toBe('playback');
    mixer.dispose();
  });

  it('returns when the microphone is refused', async () => {
    const mixer = new RoomAudioMixer();
    mixer.output();
    getUserMedia.mockRejectedValue(new Error('denied'));
    await expect(openMic()).rejects.toThrow('denied');
    expect(session.type).toBe('playback');
    mixer.dispose();
  });

  it('changes nothing in a browser without an audio session', async () => {
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    const { track, stream } = micStream();
    const stop = track.stop;
    getUserMedia.mockResolvedValue(stream);
    const mixer = new RoomAudioMixer();
    mixer.output();
    expect(await openMic()).toBe(stream);
    expect(track.stop).toBe(stop);
    mixer.dispose();
  });
});
