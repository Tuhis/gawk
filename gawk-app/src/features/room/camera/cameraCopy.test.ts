// The room camera's words (R89, docs/93 §5.6): one line per reason.
import { describe, expect, it } from 'vitest';
import type { CameraFailure } from './cameraController';
import {
  CAMERA_LABEL,
  CAMERA_NOTICE,
  CAMERA_OFF_LABEL,
  CAMERA_ON_LABEL,
  CAMERA_SETTINGS_LABEL,
  CAMERA_TERMS_LEAD,
  DOCK_FACES_LABEL,
  HIDE_CAMERA_LABEL,
  MIRROR_LABEL,
  SELF_VIEW_LABEL,
  SWITCH_CAMERA_LABEL,
  UNDOCK_FACES_LABEL,
  cameraDeviceLabel,
  cameraFailureText,
  cameraToggleLabel,
  backToLabel,
  dockFacesLabel,
  faceLabel,
  moreFacesLabel,
} from './cameraCopy';

const REASONS: CameraFailure[] = [
  'denied',
  'no-device',
  'in-use',
  'no-capture',
  'capture',
  'unsupported',
  'forbidden',
  'limit',
  'unavailable',
  'encoder',
  'lost',
  'no-publish',
  'attach-forbidden',
  'attach-bad-proof',
  'attach-not-found',
  'attach-unavailable',
  'relay-ended',
  'moderated',
];

describe('camera copy', () => {
  it('says nothing while the camera is off, starting or on', () => {
    expect(cameraFailureText({ state: 'off', reason: null })).toBeNull();
    expect(cameraFailureText({ state: 'starting', reason: null })).toBeNull();
    expect(cameraFailureText({ state: 'on', reason: null })).toBeNull();
  });

  it('permission denied and no camera each render their line', () => {
    expect(cameraFailureText({ state: 'failed', reason: 'denied' })).toBe(
      'Couldn’t use the camera. Allow camera access for this site in your browser, then try again.',
    );
    expect(cameraFailureText({ state: 'failed', reason: 'no-device' })).toBe('No camera found. Connect one, then try again.');
  });

  it('each CameraStart rejection has its own line', () => {
    expect(cameraFailureText({ state: 'failed', reason: 'unsupported' })).toBe('This room has no cameras.');
    expect(cameraFailureText({ state: 'failed', reason: 'forbidden' })).toBe('You can’t turn on a camera in this room.');
    expect(cameraFailureText({ state: 'failed', reason: 'limit' })).toBe(
      'This room has as many cameras on as it allows. Try again when someone turns theirs off.',
    );
    expect(cameraFailureText({ state: 'failed', reason: 'unavailable' })).toBe(
      'Cameras are unavailable right now. Try again in a moment.',
    );
  });

  it('a camera an operator ended says so', () => {
    expect(cameraFailureText({ state: 'ended', reason: 'moderated' })).toBe(
      'Your camera was turned off by the server operator.',
    );
  });

  it('a camera that could not be connected has its line', () => {
    expect(cameraFailureText({ state: 'failed', reason: 'no-publish' })).toBe(
      'Couldn’t connect your camera to the server. Try again in a moment.',
    );
  });

  it('each CameraAttach rejection has its own line', () => {
    expect(cameraFailureText({ state: 'failed', reason: 'attach-forbidden' })).toBe(
      'Your camera took too long to start. Turn it on again.',
    );
    expect(cameraFailureText({ state: 'failed', reason: 'attach-bad-proof' })).toBe(
      'The server couldn’t confirm your camera. Turn it on again.',
    );
    expect(cameraFailureText({ state: 'failed', reason: 'attach-not-found' })).toBe(
      'Your camera’s connection ended before it joined the room. Turn it on again.',
    );
    expect(cameraFailureText({ state: 'failed', reason: 'attach-unavailable' })).toBe(
      'The server couldn’t add your camera to the room. Try again in a moment.',
    );
  });

  it('a camera the relay ended, with nothing in the room to start it again for, says so', () => {
    expect(cameraFailureText({ state: 'failed', reason: 'relay-ended' })).toBe(
      'The server turned your camera off. Turn it on again.',
    );
  });

  it('every reason has one line, all different, each a single sentence or two', () => {
    const lines = REASONS.map((reason) => cameraFailureText({ state: 'failed', reason }));
    expect(lines.every((l) => typeof l === 'string' && l.length > 0 && !l.includes('\n'))).toBe(true);
    expect(new Set(lines).size).toBe(REASONS.length);
  });

  it('a failure without a reason still says something', () => {
    expect(cameraFailureText({ state: 'failed', reason: null })).toBe('Couldn’t start the camera.');
  });

  it('names a face for a screen reader by what it shows', () => {
    expect(faceLabel('Alice', 'live')).toBe('Alice’s camera');
    expect(faceLabel('Alice', 'connecting')).toBe('Alice’s camera, connecting');
    expect(faceLabel('Alice', 'unavailable')).toBe('Alice’s camera, not available');
    expect(faceLabel('Alice', 'off')).toBe('Alice’s camera, off');
    expect(faceLabel('', 'live')).toBe('Camera');
    expect(SELF_VIEW_LABEL).toBe('Your camera');
  });
});

// docs/93 §5.7: the new words, each exactly as the design lists it.
describe('the call’s labels', () => {
  it('names the Camera control and its two actions', () => {
    expect(CAMERA_LABEL).toBe('Camera');
    expect(CAMERA_ON_LABEL).toBe('Turn camera on');
    expect(CAMERA_OFF_LABEL).toBe('Turn camera off');
    expect(cameraToggleLabel(false)).toBe('Turn camera on');
    expect(cameraToggleLabel(true)).toBe('Turn camera off');
  });

  it('names the settings popover and what is in it', () => {
    expect(CAMERA_SETTINGS_LABEL).toBe('Camera settings');
    expect(MIRROR_LABEL).toBe('Mirror my view');
    expect(SWITCH_CAMERA_LABEL).toBe('Switch camera');
  });

  it('a camera without a label is named by its place in the list', () => {
    expect(cameraDeviceLabel('FaceTime HD Camera', 0)).toBe('FaceTime HD Camera');
    expect(cameraDeviceLabel('', 0)).toBe('Camera 1');
    expect(cameraDeviceLabel('  ', 1)).toBe('Camera 2');
  });

  it('names a face’s menu items, the dock item by what it would do', () => {
    expect(HIDE_CAMERA_LABEL).toBe('Hide camera for you');
    expect(DOCK_FACES_LABEL).toBe('Move faces below the screens');
    expect(UNDOCK_FACES_LABEL).toBe('Put faces on streams');
    expect(dockFacesLabel(false)).toBe('Move faces below the screens');
    expect(dockFacesLabel(true)).toBe('Put faces on streams');
  });

  it('a dragged face goes back to the column or to its tile’s corner (CM10)', () => {
    expect(backToLabel('column')).toBe('Back to the column');
    expect(backToLabel('corner')).toBe('Back to the corner');
  });

  it('the Camera popover says who sees the camera (the join card did, before docs/95 D15)', () => {
    expect(CAMERA_NOTICE).toBe('Your camera is seen only by people in this gawk room.');
  });

  it('the overflow bubble says how many it stands for and where it leads', () => {
    expect(moreFacesLabel(1)).toBe('1 more person: open People');
    expect(moreFacesLabel(3)).toBe('3 more people: open People');
  });
});

describe('the camera terms prompt (docs/93 D26)', () => {
  it('says what is sent, to whom, and who answers for it', () => {
    expect(CAMERA_TERMS_LEAD).toBe(
      'You are about to send your camera to the people in this room. You are responsible for ' +
        'what it shows, which must be lawful where you are. The service is provided as is, with no warranty.',
    );
  });
});
