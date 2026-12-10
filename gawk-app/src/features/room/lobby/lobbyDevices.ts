// The microphone and camera of a call's lobby and start card (R98, docs/101
// D1-D5). DOM-free: everything the browser does goes through
// LobbyDevicesDeps, so the whole lifecycle is unit-tested with fakes.
//
// The lobby opens a device only for a preview: the camera's picture and the
// microphone's level. Nothing is encoded or sent from here. At Join the
// lobby lets go of both (handOff) and says what was on; the call opens them
// again itself (D3), as an Unmute and a Camera click in the call do, and the
// browser does not ask a second time in the same page.
//
// The browser is asked only from a tap on a toggle (docs/95 OD4 still holds
// for the prompt). On arrival a device is opened by itself only when it was
// on when the last call was left AND the Permissions API says it is already
// granted, so no prompt can appear (D2, owner decision OD2). A browser that
// cannot say (Firefox has no 'microphone' or 'camera' permission name) waits
// for the tap.
//
// enumerateDevices is called only once a device is open: before that the
// list has no labels, and the lobby says nothing about devices it has not
// been allowed to use.

import { cameraConstraints, classifyCameraError, type CameraCaptureFailure } from '../../../media/camera';
import { voiceAudioConstraints } from '../voice/voiceCapture';
import type { NoiseMode } from '../voice/voicePrefs';

export type LobbyKind = 'mic' | 'camera';

// Why a device is not on. 'unsupported' never reaches the view: a browser
// that cannot open the device gets no toggle.
export type LobbyDeviceError = Exclude<CameraCaptureFailure, 'unsupported'>;

export interface LobbyDeviceOption {
  deviceId: string;
  label: string;
}

export interface LobbyDeviceState {
  // Open, and its stream is `stream`.
  on: boolean;
  // A getUserMedia is in flight (a prompt may be up).
  opening: boolean;
  error: LobbyDeviceError | null;
  stream: MediaStream | null;
  // The device in use, else the one picked for the next open (null: the
  // browser's default).
  deviceId: string | null;
  // The browser's list, filled once a device of this kind was open.
  devices: LobbyDeviceOption[];
}

export interface LobbyDevicesState {
  mic: LobbyDeviceState;
  camera: LobbyDeviceState;
}

export interface LobbyDevicesDeps {
  getUserMedia: (c: MediaStreamConstraints) => Promise<MediaStream>;
  enumerateDevices: () => Promise<Array<{ kind: string; deviceId: string; label: string }>>;
  // Whether opening the device cannot prompt. Anything but 'granted' (a
  // throw included) is false.
  permissionGranted: (kind: LobbyKind) => Promise<boolean>;
  // The noise mode the call opens the microphone in, so the preview's level
  // is the level the call will send.
  noiseMode: () => NoiseMode;
  // A pick is remembered for the call (gawk:mic-device, gawk:camera-device).
  saveDeviceId: (kind: LobbyKind, deviceId: string | null) => void;
}

export interface LobbyDevicesInit {
  micDeviceId: string | null;
  cameraDeviceId: string | null;
}

const OFF: LobbyDeviceState = { on: false, opening: false, error: null, stream: null, deviceId: null, devices: [] };

export function initialLobbyState(init: LobbyDevicesInit): LobbyDevicesState {
  return {
    mic: { ...OFF, deviceId: init.micDeviceId },
    camera: { ...OFF, deviceId: init.cameraDeviceId },
  };
}

function stopStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const t of stream.getTracks()) t.stop();
}

export class LobbyDevices {
  private state: LobbyDevicesState;
  private readonly deps: LobbyDevicesDeps;
  private readonly onChange: (s: LobbyDevicesState) => void;
  // One per kind: a newer open or a close makes an older open's stream
  // nobody's, and it is stopped as it arrives.
  private readonly gen: Record<LobbyKind, number> = { mic: 0, camera: 0 };
  private disposed = false;

  constructor(deps: LobbyDevicesDeps, onChange: (s: LobbyDevicesState) => void, init: LobbyDevicesInit) {
    this.deps = deps;
    this.onChange = onChange;
    this.state = initialLobbyState(init);
  }

  get view(): LobbyDevicesState {
    return this.state;
  }

  // On arrival: open what was left on, where the browser already allows it
  // (D2). Never prompts.
  async restore(wanted: Record<LobbyKind, boolean>): Promise<void> {
    await Promise.all(
      (['mic', 'camera'] as const).map(async (kind) => {
        if (!wanted[kind]) return;
        const gen = this.gen[kind];
        if (!(await this.deps.permissionGranted(kind))) return;
        // A tap meanwhile decided it.
        if (this.disposed || gen !== this.gen[kind]) return;
        await this.open(kind);
      }),
    );
  }

  // A tap on a toggle.
  async set(kind: LobbyKind, on: boolean): Promise<void> {
    if (this.disposed) return;
    if (on) await this.open(kind);
    else this.close(kind, null);
  }

  // A pick from a device menu: remembered, and opened at once if the device
  // is on.
  async select(kind: LobbyKind, deviceId: string): Promise<void> {
    if (this.disposed) return;
    this.deps.saveDeviceId(kind, deviceId);
    const cur = this.state[kind];
    this.patch(kind, { deviceId });
    if (cur.on || cur.opening) await this.open(kind);
  }

  // Join: what was on, and nothing held any more. The call opens them again
  // (D3).
  handOff(): Record<LobbyKind, boolean> {
    const on = { mic: this.state.mic.on || this.state.mic.opening, camera: this.state.camera.on || this.state.camera.opening };
    this.dispose();
    return on;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const kind of ['mic', 'camera'] as const) {
      this.gen[kind]++;
      stopStream(this.state[kind].stream);
    }
  }

  private async open(kind: LobbyKind): Promise<void> {
    const gen = ++this.gen[kind];
    const deviceId = this.state[kind].deviceId;
    this.patch(kind, { opening: true, error: null });
    const constraints: MediaStreamConstraints =
      kind === 'mic'
        ? { audio: voiceAudioConstraints(this.deps.noiseMode(), deviceId), video: false }
        : cameraConstraints({ deviceId, facing: deviceId ? null : 'user' });
    let stream: MediaStream;
    try {
      stream = await this.deps.getUserMedia(constraints);
    } catch (e) {
      if (this.disposed || gen !== this.gen[kind]) return;
      const failure = classifyCameraError(e);
      // A camera picked once and gone since: forget it and try the default,
      // as the call's own camera does.
      if (kind === 'camera' && deviceId && failure === 'no-device') {
        this.deps.saveDeviceId(kind, null);
        this.patch(kind, { deviceId: null });
        await this.open(kind);
        return;
      }
      this.close(kind, failure === 'unsupported' ? 'failed' : failure);
      return;
    }
    if (this.disposed || gen !== this.gen[kind]) {
      stopStream(stream);
      return;
    }
    const track = kind === 'mic' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
    if (!track) {
      stopStream(stream);
      this.close(kind, 'no-device');
      return;
    }
    // The previous stream goes once the new one is in hand (a device swap).
    stopStream(this.state[kind].stream);
    const settings = typeof track.getSettings === 'function' ? track.getSettings() : {};
    // Unplugged, or the permission was taken back.
    track.addEventListener?.('ended', () => {
      if (!this.disposed && gen === this.gen[kind]) this.close(kind, null);
    });
    this.patch(kind, { on: true, opening: false, error: null, stream, deviceId: settings.deviceId ?? deviceId });
    const devices = await this.listDevices(kind);
    if (this.disposed || gen !== this.gen[kind]) return;
    this.patch(kind, { devices });
  }

  private close(kind: LobbyKind, error: LobbyDeviceError | null): void {
    this.gen[kind]++;
    stopStream(this.state[kind].stream);
    this.patch(kind, { on: false, opening: false, stream: null, error });
  }

  private async listDevices(kind: LobbyKind): Promise<LobbyDeviceOption[]> {
    const want = kind === 'mic' ? 'audioinput' : 'videoinput';
    try {
      const all = await this.deps.enumerateDevices();
      // Chromium lists "default" and "communications" aliases beside the
      // real microphones; they are the same devices again.
      return all
        .filter((d) => d.kind === want && d.deviceId !== '' && d.deviceId !== 'default' && d.deviceId !== 'communications')
        .map((d) => ({ deviceId: d.deviceId, label: d.label }));
    } catch {
      return [];
    }
  }

  private patch(kind: LobbyKind, p: Partial<LobbyDeviceState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, [kind]: { ...this.state[kind], ...p } };
    this.onChange(this.state);
  }
}

// The Permissions API's word on a device, without prompting.
export async function devicePermissionGranted(kind: LobbyKind): Promise<boolean> {
  try {
    const permissions = typeof navigator === 'undefined' ? undefined : navigator.permissions;
    if (!permissions || typeof permissions.query !== 'function') return false;
    const status = await permissions.query({ name: (kind === 'mic' ? 'microphone' : 'camera') as PermissionName });
    return status.state === 'granted';
  } catch {
    return false;
  }
}
