// Room cameras (R89, docs/93 D5, §5.3): the capture entry point for a camera
// and its encode profile. A third way into capture beside getDisplayMedia
// (capture.ts) and the microphone (features/room/voice/voiceCapture.ts); the
// frame pump is capture.ts's own, so a camera gets the MSTP path on Chromium
// and the <video> + requestVideoFrameCallback path on Firefox with no second
// copy of either.
//
// The CLAUDE.md rule holds here as everywhere: the encoder is configured from
// the VideoFrame in hand (cameraEncodeConfig takes a frame's size), never from
// getSettings(). getSettings() is read below for exactly two things that no
// frame carries: which device the browser opened and which way it faces.

import { startCapture, stopCapture, type FrameHandler } from './capture';
import { computeTargetSize, type ResolutionRung } from './ladder';
import { DEFAULT_CODEC_PREFERENCES, type CaptureConfig } from './types';

// docs/93 D5 (OD3): 1280×720, 30 fps, about 1.2 Mbit/s. One rate for every
// viewer; never the stream ladder (ladder.ts, tuned for 1080p60). CM0
// confirms the bitrate, and the GOP with it: one second, not the stream's
// half, because at this rate a keyframe every 500 ms would spend most of the
// budget on keyframes. A joining viewer is primed from the relay's cached
// keyframe either way.
export const CAMERA_PROFILE = {
  width: 1280,
  height: 720,
  framerate: 30,
  bitrate: 1_200_000,
  keyframeIntervalMs: 1000,
} as const;

// The preprocessor rung that caps a camera delivering more than the profile
// (its longer side to 1280) and gates it to the profile's rate.
export const CAMERA_RESOLUTION_RUNG: ResolutionRung = 720;

// A camera that delivers less than 720p is sent at what it delivers, at a
// bitrate scaled by its pixel count, but never below this.
const CAMERA_MIN_BITRATE = 200_000;

export type CameraFacing = 'user' | 'environment';

// Which camera to open. A deviceId wins over a facing; neither means the
// browser's default camera.
export interface CameraChoice {
  deviceId?: string | null;
  facing?: CameraFacing | null;
}

export function cameraConstraints(choice: CameraChoice = {}): MediaStreamConstraints {
  const video: MediaTrackConstraints = {
    width: { ideal: CAMERA_PROFILE.width },
    height: { ideal: CAMERA_PROFILE.height },
    frameRate: { ideal: CAMERA_PROFILE.framerate, max: CAMERA_PROFILE.framerate },
  };
  if (choice.deviceId) video.deviceId = { exact: choice.deviceId };
  else if (choice.facing) video.facingMode = { ideal: choice.facing };
  return { video, audio: false };
}

function even(n: number): number {
  return n - (n % 2);
}

// The size a frame is encoded at: the frame's own, capped to the profile.
export function cameraEncodeSize(frameWidth: number, frameHeight: number): { width: number; height: number } {
  const capped = computeTargetSize(frameWidth, frameHeight, CAMERA_RESOLUTION_RUNG);
  const size = capped ?? { width: frameWidth, height: frameHeight };
  return { width: even(size.width), height: even(size.height) };
}

// The encoder config for a camera frame of this size (already capped by the
// preprocessor): the existing codec negotiation, the profile's rate, and a
// bitrate that follows the pixels the camera actually delivers.
export function cameraEncodeConfig(frameWidth: number, frameHeight: number): CaptureConfig {
  const { width, height } = cameraEncodeSize(frameWidth, frameHeight);
  const share = (width * height) / (CAMERA_PROFILE.width * CAMERA_PROFILE.height);
  const bitrate = Math.round(Math.min(CAMERA_PROFILE.bitrate, Math.max(CAMERA_MIN_BITRATE, CAMERA_PROFILE.bitrate * share)));
  return {
    codecPreferences: DEFAULT_CODEC_PREFERENCES,
    width,
    height,
    bitrate,
    framerate: CAMERA_PROFILE.framerate,
    keyframeIntervalMs: CAMERA_PROFILE.keyframeIntervalMs,
  };
}

// Why a camera could not be opened. Structural, from the DOMException name,
// never from its message.
// - 'denied': the user or the browser refused the permission.
// - 'no-device': there is no camera, or the one asked for is gone.
// - 'in-use': a camera exists but would not start (another app holds it).
// - 'unsupported': this browser has no getUserMedia (an insecure origin too).
// - 'failed': anything else.
export type CameraCaptureFailure = 'denied' | 'no-device' | 'in-use' | 'unsupported' | 'failed';

export class CameraCaptureError extends Error {
  readonly kind: CameraCaptureFailure;
  constructor(kind: CameraCaptureFailure, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'CameraCaptureError';
    this.kind = kind;
    this.cause = cause;
  }
}

export function classifyCameraError(e: unknown): CameraCaptureFailure {
  switch ((e as { name?: unknown } | null)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'denied';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'no-device';
    case 'NotReadableError':
    case 'AbortError':
      return 'in-use';
    default:
      return 'failed';
  }
}

export interface CameraDevice {
  deviceId: string;
  // Empty until the page holds the camera permission.
  label: string;
}

// The cameras this browser lists. Never throws: no list is an empty list.
export async function listCameras(): Promise<CameraDevice[]> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'videoinput' && d.deviceId !== '')
      .map((d) => ({ deviceId: d.deviceId, label: d.label }));
  } catch {
    return [];
  }
}

// One open camera: its stream (the self view's source), what the browser
// opened, and its frames. stop() ends the pump and the track.
export interface CameraCaptureLike {
  readonly stream: MediaStream;
  readonly deviceId: string | null;
  // Null where the camera does not say which way it faces (a desktop webcam):
  // such a device has no front/back switch.
  readonly facing: CameraFacing | null;
  startFrames(onFrame: FrameHandler): Promise<void>;
  // The track ended by itself (unplugged, permission revoked).
  onEnded(cb: () => void): void;
  stop(): void;
}

// Opens a camera. Rejects with a CameraCaptureError; a stream the browser
// handed over is stopped before any rejection.
export async function openCamera(choice: CameraChoice = {}): Promise<CameraCaptureLike> {
  if (typeof navigator === 'undefined' || typeof navigator.mediaDevices?.getUserMedia !== 'function') {
    throw new CameraCaptureError('unsupported', 'this browser cannot open a camera');
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(cameraConstraints(choice));
  } catch (e) {
    throw new CameraCaptureError(classifyCameraError(e), e);
  }
  const track = stream.getVideoTracks()[0];
  if (!track) {
    for (const t of stream.getTracks()) t.stop();
    throw new CameraCaptureError('no-device', 'the camera delivered no video track');
  }
  let handle: Awaited<ReturnType<typeof startCapture>>;
  try {
    // The grant is already in hand, so startCapture only builds the pump; its
    // config is the display-capture request's and is not read on this path.
    handle = await startCapture(cameraEncodeConfig(CAMERA_PROFILE.width, CAMERA_PROFILE.height), Promise.resolve({ stream, track, audioUnavailable: false }));
  } catch (e) {
    for (const t of stream.getTracks()) t.stop();
    throw new CameraCaptureError('failed', e);
  }
  const settings = typeof track.getSettings === 'function' ? track.getSettings() : {};
  const facing = settings.facingMode === 'user' || settings.facingMode === 'environment' ? settings.facingMode : null;
  return {
    stream,
    deviceId: settings.deviceId ?? choice.deviceId ?? null,
    facing,
    startFrames: (onFrame) => handle.startFrames(onFrame),
    onEnded: (cb) => track.addEventListener('ended', cb),
    stop: () => stopCapture(handle),
  };
}
