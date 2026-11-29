// The room camera's words (R89, docs/93 §5.6), kept apart from the
// components so they are unit-tested on their own. One line per reason the
// camera is not on, as failureText in voice/voiceCopy.ts does for the
// microphone. The call bar's labels (docs/93 §5.7) belong to the layout.

import type { CameraFailure, CameraViewState } from './cameraController';
import type { FaceState } from './facePlayer';

const FAILURE_TEXT: Record<CameraFailure, string> = {
  denied: 'Couldn’t use the camera. Allow camera access for this site in your browser, then try again.',
  'no-device': 'No camera found. Connect one, then try again.',
  'in-use': 'Couldn’t start the camera. Another app may be using it.',
  'no-capture': 'This browser can’t open a camera here.',
  capture: 'Couldn’t start the camera.',
  unsupported: 'This room has no cameras.',
  forbidden: 'You can’t turn on a camera in this room.',
  limit: 'This room has as many cameras on as it allows. Try again when someone turns theirs off.',
  unavailable: 'Cameras are unavailable right now. Try again in a moment.',
  encoder: 'This browser couldn’t encode the camera’s video.',
  lost: 'Your camera lost its connection to the server. Turn it on again.',
  moderated: 'Your camera was turned off by the server operator.',
};

// The one line under the Camera button while the camera is 'failed' or
// 'ended'; null in every other state.
export function cameraFailureText(s: Pick<CameraViewState, 'state' | 'reason'>): string | null {
  if (s.state !== 'failed' && s.state !== 'ended') return null;
  return FAILURE_TEXT[s.reason ?? 'capture'];
}

// What a face says to a screen reader, by what it shows.
export function faceLabel(name: string, state: FaceState): string {
  const who = name === '' ? 'Camera' : `${name}’s camera`;
  switch (state) {
    case 'live':
      return who;
    case 'connecting':
      return `${who}, connecting`;
    case 'unavailable':
      return `${who}, not available`;
    default:
      return `${who}, off`;
  }
}

export const SELF_VIEW_LABEL = 'Your camera';
