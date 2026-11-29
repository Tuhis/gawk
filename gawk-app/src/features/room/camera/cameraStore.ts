// The room camera's view state (cameraController.ts publishes into it) and
// the "Mirror my view" preference, for the room view to render from. Not
// persisted; what a device remembers is in cameraPrefs.ts.

import { create } from 'zustand';
import { INITIAL_CAMERA_STATE, type CameraViewState } from './cameraController';
import { loadCameraDeviceId, loadMirror } from './cameraPrefs';

export interface CameraStoreState extends CameraViewState {
  // The self view is mirrored (the picture others get never is).
  mirror: boolean;
  set: (patch: Partial<CameraStoreState>) => void;
  reset: () => void;
}

function stored(): Partial<CameraStoreState> {
  return { mirror: loadMirror(), deviceId: loadCameraDeviceId() };
}

export const useCameraStore = create<CameraStoreState>((set) => ({
  ...INITIAL_CAMERA_STATE,
  mirror: true,
  ...stored(),
  set: (patch) => set(patch),
  reset: () => set({ ...INITIAL_CAMERA_STATE, ...stored() }),
}));
