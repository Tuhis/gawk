// What a device remembers about room cameras (R89): the last on/off choice
// for the join card (docs/93 OD15: off the first time, then whatever this
// device last chose), the camera picked, and "Mirror my view". Per device,
// never per room, and never the stream's settings.

import { readStored, writeStored } from '../../../lib/storage';

const KEY_ON = 'gawk:camera-on';
const KEY_DEVICE = 'gawk:camera-device';
const KEY_MIRROR = 'gawk:camera-mirror';

// The camera toggle's starting state on the join card.
export function loadCameraOn(): boolean {
  return readStored(KEY_ON) === '1';
}

export function saveCameraOn(on: boolean): void {
  writeStored(KEY_ON, on ? '1' : '0');
}

// The deviceId last picked, or null for the browser's default camera.
export function loadCameraDeviceId(): string | null {
  const id = readStored(KEY_DEVICE);
  return id === null || id === '' ? null : id;
}

export function saveCameraDeviceId(deviceId: string | null): void {
  writeStored(KEY_DEVICE, deviceId);
}

// The self view is mirrored unless the user turned it off.
export function loadMirror(): boolean {
  return readStored(KEY_MIRROR) !== '0';
}

export function saveMirror(mirror: boolean): void {
  writeStored(KEY_MIRROR, mirror ? '1' : '0');
}
