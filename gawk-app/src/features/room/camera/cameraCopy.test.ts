// The room camera's words (R89, docs/93 §5.6): one line per reason.
import { describe, expect, it } from 'vitest';
import type { CameraFailure } from './cameraController';
import { SELF_VIEW_LABEL, cameraFailureText, faceLabel } from './cameraCopy';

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
