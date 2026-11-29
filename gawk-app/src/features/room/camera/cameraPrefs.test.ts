// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  loadCameraDeviceId,
  loadCameraOn,
  loadMirror,
  saveCameraDeviceId,
  saveCameraOn,
  saveMirror,
} from './cameraPrefs';

beforeEach(() => localStorage.clear());

describe('camera preferences', () => {
  it('the camera is off the first time, then whatever this device last chose (docs/93 OD15)', () => {
    expect(loadCameraOn()).toBe(false);
    saveCameraOn(true);
    expect(loadCameraOn()).toBe(true);
    saveCameraOn(false);
    expect(loadCameraOn()).toBe(false);
  });

  it('the self view is mirrored by default and remembers being turned off', () => {
    expect(loadMirror()).toBe(true);
    saveMirror(false);
    expect(loadMirror()).toBe(false);
    saveMirror(true);
    expect(loadMirror()).toBe(true);
  });

  it('remembers the camera picked, and forgets it', () => {
    expect(loadCameraDeviceId()).toBeNull();
    saveCameraDeviceId('cam-b');
    expect(loadCameraDeviceId()).toBe('cam-b');
    saveCameraDeviceId(null);
    expect(loadCameraDeviceId()).toBeNull();
  });
});
