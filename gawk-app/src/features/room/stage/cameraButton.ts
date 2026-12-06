// The Camera button's two rules (R89, docs/93 §5.6), for the call bar
// (the join card that shared them went with R91, docs/95 D15).

import type { RoomCamera } from '../camera/RoomCamera';

// The camera is on, or on its way: the button is filled and turns it off.
export function cameraIsOn(camera: Pick<RoomCamera, 'state'>): boolean {
  return camera.state === 'on' || camera.state === 'starting';
}

// One press of the Camera button. A failed camera is tried again; one an
// operator ended is only dismissed (the relay refuses it for this session).
export function pressCamera(camera: Pick<RoomCamera, 'state' | 'turnOn' | 'turnOff'>): void {
  if (cameraIsOn(camera)) {
    camera.turnOff();
    return;
  }
  if (camera.state === 'failed') camera.turnOff();
  if (camera.state === 'ended') {
    camera.turnOff();
    return;
  }
  camera.turnOn();
}
