// How many faces the page shows and how many are live (R93, docs/97 §5.3):
// the call session's telemetry counts them. Each FaceVideo of somebody
// else's camera notes its state here and forgets it when it unmounts. Module
// state, one per page, like lib/visibility.ts: there is one room view.

import type { FaceState } from './facePlayer';

const faces = new Map<object, FaceState>();

export function noteFace(face: object, state: FaceState): void {
  faces.set(face, state);
}

export function forgetFace(face: object): void {
  faces.delete(face);
}

// Shown: a face with a camera to show (dialling, live or unavailable).
// Live: pictures arriving.
export function faceCounts(): { shown: number; live: number } {
  let shown = 0;
  let live = 0;
  for (const s of faces.values()) {
    if (s !== 'off') shown++;
    if (s === 'live') live++;
  }
  return { shown, live };
}

// For tests.
export function resetFaceCensusForTests(): void {
  faces.clear();
}
