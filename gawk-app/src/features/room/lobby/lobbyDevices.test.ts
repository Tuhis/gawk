// The lobby's microphone and camera (R98, docs/101 D1-D5) against fakes:
// nothing is asked on arrival unless it was left on and is already allowed;
// a tap opens, a second tap stops every track; a stream that arrives after
// the person changed their mind is stopped; a pick is remembered and swaps
// the device; a camera that is gone falls back to the default; the list is
// read only once a device is open; and Join lets go of everything.

import { describe, expect, it, vi } from 'vitest';
import { LobbyDevices, type LobbyDevicesDeps, type LobbyDevicesState, type LobbyKind } from './lobbyDevices';
import { voiceAudioConstraints } from '../voice/voiceCapture';

class FakeTrack {
  stopped = false;
  readonly listeners: Array<() => void> = [];
  readonly kind: 'audio' | 'video';
  readonly deviceId: string;
  constructor(kind: 'audio' | 'video', deviceId: string) {
    this.kind = kind;
    this.deviceId = deviceId;
  }
  stop() {
    this.stopped = true;
  }
  getSettings() {
    return { deviceId: this.deviceId };
  }
  addEventListener(_: string, cb: () => void) {
    this.listeners.push(cb);
  }
}

function fakeStream(track: FakeTrack): MediaStream {
  return {
    getTracks: () => [track],
    getAudioTracks: () => (track.kind === 'audio' ? [track] : []),
    getVideoTracks: () => (track.kind === 'video' ? [track] : []),
  } as unknown as MediaStream;
}

interface Pending {
  constraints: MediaStreamConstraints;
  resolve: (deviceId?: string) => FakeTrack;
  reject: (name: string) => void;
}

function setup(over: Partial<LobbyDevicesDeps> = {}, granted: Partial<Record<LobbyKind, boolean>> = {}) {
  const pending: Pending[] = [];
  const saved: Array<[LobbyKind, string | null]> = [];
  const deps: LobbyDevicesDeps = {
    getUserMedia: (constraints) =>
      new Promise<MediaStream>((res, rej) => {
        pending.push({
          constraints,
          resolve: (deviceId = constraints.audio ? 'mic-a' : 'cam-a') => {
            const t = new FakeTrack(constraints.audio ? 'audio' : 'video', deviceId);
            res(fakeStream(t));
            return t;
          },
          reject: (name) => rej(Object.assign(new Error(name), { name })),
        });
      }),
    enumerateDevices: vi.fn(async () => [
      { kind: 'audioinput', deviceId: 'default', label: 'Default' },
      { kind: 'audioinput', deviceId: 'mic-a', label: 'Built-in' },
      { kind: 'audioinput', deviceId: 'mic-b', label: 'USB' },
      { kind: 'videoinput', deviceId: 'cam-a', label: 'FaceTime' },
      { kind: 'audiooutput', deviceId: 'out', label: 'Speakers' },
    ]),
    permissionGranted: vi.fn(async (kind: LobbyKind) => granted[kind] === true),
    noiseMode: () => 'rnnoise',
    saveDeviceId: (kind, id) => saved.push([kind, id]),
    ...over,
  };
  let state: LobbyDevicesState | null = null;
  const ctrl = new LobbyDevices(deps, (s) => (state = s), { micDeviceId: null, cameraDeviceId: null });
  return { ctrl, deps, pending, saved, view: () => state ?? ctrl.view };
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe('arrival (D2)', () => {
  it('opens nothing when nothing was left on, and asks the browser nothing', async () => {
    const { ctrl, deps, pending } = setup({}, { mic: true, camera: true });
    await ctrl.restore({ mic: false, camera: false });
    expect(pending).toHaveLength(0);
    expect(deps.permissionGranted).not.toHaveBeenCalled();
    expect(deps.enumerateDevices).not.toHaveBeenCalled();
  });

  it('opens what was left on only where the browser already allows it', async () => {
    const { ctrl, pending } = setup({}, { mic: true, camera: false });
    const done = ctrl.restore({ mic: true, camera: true });
    await flush();
    expect(pending).toHaveLength(1);
    expect(pending[0].constraints).toEqual({ audio: voiceAudioConstraints('rnnoise', null), video: false });
    pending[0].resolve();
    await done;
    expect(ctrl.view.mic.on).toBe(true);
    expect(ctrl.view.camera.on).toBe(false);
  });

  it('a tap while the permission is being asked about wins', async () => {
    let answer: (v: boolean) => void = () => {};
    const { ctrl, pending } = setup({ permissionGranted: () => new Promise((r) => (answer = r)) });
    const done = ctrl.restore({ mic: true, camera: false });
    void ctrl.set('mic', false);
    answer(true);
    await done;
    expect(pending).toHaveLength(0);
    expect(ctrl.view.mic.on).toBe(false);
  });
});

describe('the toggles', () => {
  it('a tap opens the device, lists the devices once it is open, and a second tap stops it', async () => {
    const { ctrl, deps, pending, view } = setup();
    const opening = ctrl.set('mic', true);
    expect(view().mic.opening).toBe(true);
    expect(deps.enumerateDevices).not.toHaveBeenCalled();
    const track = pending[0].resolve();
    await opening;
    expect(view().mic).toMatchObject({ on: true, opening: false, deviceId: 'mic-a', error: null });
    // Chromium's "default" alias and the outputs are left out.
    expect(view().mic.devices.map((d) => d.deviceId)).toEqual(['mic-a', 'mic-b']);
    await ctrl.set('mic', false);
    expect(track.stopped).toBe(true);
    expect(view().mic).toMatchObject({ on: false, stream: null });
  });

  it('the camera opens the one facing the user, with the call’s constraints', async () => {
    const { ctrl, pending, view } = setup();
    const opening = ctrl.set('camera', true);
    expect(pending[0].constraints.audio).toBe(false);
    expect((pending[0].constraints.video as MediaTrackConstraints).facingMode).toEqual({ ideal: 'user' });
    pending[0].resolve();
    await opening;
    expect(view().camera.devices).toEqual([{ deviceId: 'cam-a', label: 'FaceTime' }]);
  });

  it('a stream that arrives after the person turned it off is stopped at once', async () => {
    const { ctrl, pending, view } = setup();
    const opening = ctrl.set('camera', true);
    await ctrl.set('camera', false);
    const track = pending[0].resolve();
    await opening;
    expect(track.stopped).toBe(true);
    expect(view().camera.on).toBe(false);
  });

  it('a refusal is a typed error and leaves it off', async () => {
    const { ctrl, pending, view } = setup();
    const opening = ctrl.set('mic', true);
    pending[0].reject('NotAllowedError');
    await opening;
    expect(view().mic).toMatchObject({ on: false, opening: false, error: 'denied' });
    const again = ctrl.set('mic', true);
    expect(view().mic.error).toBeNull();
    pending[1].reject('NotReadableError');
    await again;
    expect(view().mic.error).toBe('in-use');
  });

  it('a track that ends by itself (unplugged) turns the toggle off', async () => {
    const { ctrl, pending, view } = setup();
    const opening = ctrl.set('mic', true);
    const track = pending[0].resolve();
    await opening;
    track.listeners.forEach((cb) => cb());
    expect(view().mic.on).toBe(false);
  });
});

describe('picking a device (D4)', () => {
  it('is remembered, and swaps an open device: the new stream first, then the old one stops', async () => {
    const { ctrl, pending, saved, view } = setup();
    const opening = ctrl.set('mic', true);
    const first = pending[0].resolve();
    await opening;
    const swap = ctrl.select('mic', 'mic-b');
    expect(saved).toEqual([['mic', 'mic-b']]);
    expect(pending[1].constraints).toEqual({ audio: voiceAudioConstraints('rnnoise', 'mic-b'), video: false });
    expect(first.stopped).toBe(false);
    pending[1].resolve('mic-b');
    await swap;
    expect(first.stopped).toBe(true);
    expect(view().mic).toMatchObject({ on: true, deviceId: 'mic-b' });
  });

  it('on a device that is off, is only remembered', async () => {
    const { ctrl, pending, saved, view } = setup();
    await ctrl.select('camera', 'cam-b');
    expect(pending).toHaveLength(0);
    expect(saved).toEqual([['camera', 'cam-b']]);
    expect(view().camera.deviceId).toBe('cam-b');
  });

  it('a camera picked once and gone since is forgotten, and the default is opened', async () => {
    const { ctrl, pending, saved, view } = setup();
    await ctrl.select('camera', 'cam-gone');
    const opening = ctrl.set('camera', true);
    expect((pending[0].constraints.video as MediaTrackConstraints).deviceId).toEqual({ exact: 'cam-gone' });
    pending[0].reject('OverconstrainedError');
    await flush();
    expect(saved).toContainEqual(['camera', null]);
    expect((pending[1].constraints.video as MediaTrackConstraints).deviceId).toBeUndefined();
    pending[1].resolve();
    await opening;
    expect(view().camera).toMatchObject({ on: true, deviceId: 'cam-a' });
  });
});

describe('Join (D3)', () => {
  it('lets go of every track and says what was on', async () => {
    const { ctrl, pending } = setup();
    const mic = ctrl.set('mic', true);
    const micTrack = pending[0].resolve();
    await mic;
    void ctrl.set('camera', true);
    // A camera still being asked for counts as on: the person asked for it.
    expect(ctrl.handOff()).toEqual({ mic: true, camera: true });
    expect(micTrack.stopped).toBe(true);
    const late = pending[1].resolve();
    await flush();
    expect(late.stopped).toBe(true);
  });

  it('nothing on is nothing on', () => {
    const { ctrl } = setup();
    expect(ctrl.handOff()).toEqual({ mic: false, camera: false });
  });
});
