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
  'no-publish': 'Couldn’t connect your camera to the server. Try again in a moment.',
  'attach-forbidden': 'Your camera took too long to start. Turn it on again.',
  'attach-bad-proof': 'The server couldn’t confirm your camera. Turn it on again.',
  'attach-not-found': 'Your camera’s connection ended before it joined the room. Turn it on again.',
  'attach-unavailable': 'The server couldn’t add your camera to the room. Try again in a moment.',
  'relay-ended': 'The server turned your camera off. Turn it on again.',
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

// ---- The call's labels (docs/93 §5.7) ---------------------------------------

// The call bar's Camera control (D17) and its settings popover.
export const CAMERA_LABEL = 'Camera';
export const CAMERA_ON_LABEL = 'Turn camera on';
export const CAMERA_OFF_LABEL = 'Turn camera off';
export const CAMERA_SETTINGS_LABEL = 'Camera settings';
export const MIRROR_LABEL = 'Mirror my view';
// Phones: front ⇄ back.
export const SWITCH_CAMERA_LABEL = 'Switch camera';

export function cameraToggleLabel(on: boolean): string {
  return on ? CAMERA_OFF_LABEL : CAMERA_ON_LABEL;
}

// A camera in the picker: its own label once the browser gives one (after
// the permission), else its place in the list.
export function cameraDeviceLabel(label: string, index: number): string {
  return label.trim() !== '' ? label : `Camera ${index + 1}`;
}

// A face's context menu (§5.6, OD4).
export const HIDE_CAMERA_LABEL = 'Hide camera for you';
// R91 CL13: the faces of several screens' sharers move off their screens
// into the row of tiles under them (it was a side gutter).
export const DOCK_FACES_LABEL = 'Move faces below the screens';
export const UNDOCK_FACES_LABEL = 'Put faces on streams';

export function dockFacesLabel(docked: boolean): string {
  return docked ? UNDOCK_FACES_LABEL : DOCK_FACES_LABEL;
}

// A dragged face's way back (CM10): to the Focus column, or to the corner of
// its streamer's tile.
export const BACK_TO_COLUMN_LABEL = 'Back to the column';
export const BACK_TO_CORNER_LABEL = 'Back to the corner';

export function backToLabel(home: 'column' | 'corner'): string {
  return home === 'column' ? BACK_TO_COLUMN_LABEL : BACK_TO_CORNER_LABEL;
}

// The camera sentence (D19), in the Camera popover since R91 (the join card
// it was written for went with the panel's Voice section, docs/95 D15): the
// voice notice says the channel may be shared with people outside gawk,
// which is not true of the camera.
export const CAMERA_NOTICE = 'Your camera is seen only by people in this gawk room.';

// The terms prompt before the first camera start (docs/93 D26): a camera is a
// broadcast, screened like a stream, so it carries the same acknowledgment.
export const CAMERA_TERMS_LEAD =
  'You are about to send your camera to the people in this room. You are responsible for ' +
  'what it shows, which must be lawful where you are. The service is provided as is, with no warranty.';

// The "+N" bubble that stands for the people a column has no room for.
export function moreFacesLabel(n: number): string {
  return `${n} more ${n === 1 ? 'person' : 'people'}: open People`;
}
