// The camera's profile and capture entry point (R89 CM3, docs/93 D5).
import { afterEach, describe, expect, it, vi } from 'vitest';

const startCapture = vi.fn();
const stopCapture = vi.fn();
vi.mock('./capture', () => ({
  startCapture: (...args: unknown[]) => startCapture(...args),
  stopCapture: (...args: unknown[]) => stopCapture(...args),
}));

import {
  CAMERA_PROFILE,
  CameraCaptureError,
  cameraConstraints,
  cameraEncodeConfig,
  cameraEncodeSize,
  classifyCameraError,
  listCameras,
  openCamera,
} from './camera';
import { DEFAULT_CODEC_PREFERENCES } from './types';

function fakeTrack(settings: MediaTrackSettings = {}) {
  return { stop: vi.fn(), getSettings: () => settings, addEventListener: vi.fn() };
}

function stubMedia(getUserMedia: (c: MediaStreamConstraints) => Promise<unknown>, devices: unknown[] = []) {
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, enumerateDevices: async () => devices } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  startCapture.mockReset();
  stopCapture.mockReset();
});

describe('camera profile (docs/93 D5)', () => {
  it('is 1280×720 at 30 fps and about 1.2 Mbit/s', () => {
    expect(CAMERA_PROFILE).toMatchObject({ width: 1280, height: 720, framerate: 30, bitrate: 1_200_000 });
  });

  it('asks the camera for the profile, by device or by facing', () => {
    expect(cameraConstraints()).toEqual({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } },
      audio: false,
    });
    expect((cameraConstraints({ deviceId: 'cam-b' }).video as MediaTrackConstraints).deviceId).toEqual({ exact: 'cam-b' });
    expect((cameraConstraints({ facing: 'environment' }).video as MediaTrackConstraints).facingMode).toEqual({
      ideal: 'environment',
    });
    // A chosen device wins over a facing.
    const both = cameraConstraints({ deviceId: 'cam-b', facing: 'user' }).video as MediaTrackConstraints;
    expect(both.deviceId).toEqual({ exact: 'cam-b' });
    expect(both.facingMode).toBeUndefined();
  });

  it('encodes a 720p frame at the profile, through the existing codec negotiation', () => {
    expect(cameraEncodeConfig(1280, 720)).toEqual({
      codecPreferences: DEFAULT_CODEC_PREFERENCES,
      width: 1280,
      height: 720,
      bitrate: 1_200_000,
      framerate: 30,
      keyframeIntervalMs: CAMERA_PROFILE.keyframeIntervalMs,
    });
  });

  it('a camera that delivers less than 720p is sent at what it delivers, at a bitrate to match', () => {
    const vga = cameraEncodeConfig(640, 480);
    expect(vga).toMatchObject({ width: 640, height: 480, framerate: 30 });
    expect(vga.bitrate).toBe(400_000);
    expect(cameraEncodeConfig(320, 240).bitrate).toBe(200_000); // the floor
  });

  it('a camera that delivers more is capped to the profile, never above its bitrate', () => {
    expect(cameraEncodeSize(1920, 1080)).toEqual({ width: 1280, height: 720 });
    expect(cameraEncodeConfig(1920, 1080).bitrate).toBe(1_200_000);
    // A phone held upright: the longer side is the height.
    expect(cameraEncodeSize(720, 1280)).toEqual({ width: 720, height: 1280 });
    expect(cameraEncodeSize(1080, 1920)).toEqual({ width: 720, height: 1280 });
  });

  it('rounds odd sizes down to even', () => {
    expect(cameraEncodeSize(641, 361)).toEqual({ width: 640, height: 360 });
  });
});

describe('opening a camera', () => {
  it('types the failure from the error name', () => {
    expect(classifyCameraError({ name: 'NotAllowedError' })).toBe('denied');
    expect(classifyCameraError({ name: 'SecurityError' })).toBe('denied');
    expect(classifyCameraError({ name: 'NotFoundError' })).toBe('no-device');
    expect(classifyCameraError({ name: 'OverconstrainedError' })).toBe('no-device');
    expect(classifyCameraError({ name: 'NotReadableError' })).toBe('in-use');
    expect(classifyCameraError(new Error('odd'))).toBe('failed');
  });

  it('opens the chosen camera and hands its frames to the shared pump', async () => {
    const track = fakeTrack({ deviceId: 'cam-b', facingMode: 'user' });
    const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
    const asked: MediaStreamConstraints[] = [];
    stubMedia(async (c) => {
      asked.push(c);
      return stream;
    });
    const handle = { startFrames: vi.fn(async () => {}) };
    startCapture.mockResolvedValue(handle);
    const cam = await openCamera({ deviceId: 'cam-b' });
    expect((asked[0].video as MediaTrackConstraints).deviceId).toEqual({ exact: 'cam-b' });
    expect(cam.stream).toBe(stream);
    expect(cam.deviceId).toBe('cam-b');
    expect(cam.facing).toBe('user');
    // The grant is passed in: the pump never prompts for a display.
    await expect(startCapture.mock.calls[0][1]).resolves.toMatchObject({ stream, track });
    const onFrame = vi.fn();
    await cam.startFrames(onFrame);
    expect(handle.startFrames).toHaveBeenCalledWith(onFrame);
    cam.stop();
    expect(stopCapture).toHaveBeenCalledWith(handle);
  });

  it('a desktop camera reports no facing', async () => {
    const track = fakeTrack({ deviceId: 'webcam' });
    stubMedia(async () => ({ getVideoTracks: () => [track], getTracks: () => [track] }));
    startCapture.mockResolvedValue({ startFrames: vi.fn() });
    expect((await openCamera()).facing).toBeNull();
  });

  it('a refused permission is a typed error', async () => {
    stubMedia(async () => {
      throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    });
    const err = await openCamera().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CameraCaptureError);
    expect((err as CameraCaptureError).kind).toBe('denied');
    expect(startCapture).not.toHaveBeenCalled();
  });

  it('no camera is a typed error', async () => {
    stubMedia(async () => {
      throw Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' });
    });
    expect(((await openCamera().catch((e: unknown) => e)) as CameraCaptureError).kind).toBe('no-device');
  });

  it('a browser without getUserMedia is a typed error', async () => {
    vi.stubGlobal('navigator', {});
    expect(((await openCamera().catch((e: unknown) => e)) as CameraCaptureError).kind).toBe('unsupported');
  });

  it('a stream without a video track is stopped before the error', async () => {
    const audio = { stop: vi.fn() };
    stubMedia(async () => ({ getVideoTracks: () => [], getTracks: () => [audio] }));
    expect(((await openCamera().catch((e: unknown) => e)) as CameraCaptureError).kind).toBe('no-device');
    expect(audio.stop).toHaveBeenCalled();
  });

  it('a pump that cannot be built stops the track it was given', async () => {
    const track = fakeTrack();
    stubMedia(async () => ({ getVideoTracks: () => [track], getTracks: () => [track] }));
    startCapture.mockRejectedValue(new Error('no pump'));
    expect(((await openCamera().catch((e: unknown) => e)) as CameraCaptureError).kind).toBe('failed');
    expect(track.stop).toHaveBeenCalled();
  });

  it('lists the cameras, and an unreadable list is an empty one', async () => {
    stubMedia(async () => ({}), [
      { kind: 'videoinput', deviceId: 'a', label: 'Front' },
      { kind: 'audioinput', deviceId: 'm', label: 'Mic' },
      { kind: 'videoinput', deviceId: '', label: '' },
    ]);
    expect(await listCameras()).toEqual([{ deviceId: 'a', label: 'Front' }]);
    vi.stubGlobal('navigator', {});
    expect(await listCameras()).toEqual([]);
  });
});
