// The streamer's face on their own stream (R89, docs/93 §5.5, D15): 72 px in
// the bottom left of their tile in Grid and Fit, and on the corner of their
// thumbnail in Focus. Null when nobody rides the stream: a streamer with no
// camera has no bubble there, their name chip is enough.

import type { CSSProperties, ReactNode } from 'react';
import { Face, type FaceMenuOpener } from './Face';
import { THUMB_FACE_PX, TILE_FACE_PX, faceMenuHasParts } from './stagePeople';
import type { CallStage } from './useCallStage';

export function tileFace(call: CallStage, broadcastId: string, thumbnail: boolean, onMenu: FaceMenuOpener): ReactNode {
  const person = call.placement.onStream.get(broadcastId);
  if (!person) return undefined;
  return (
    <Face
      person={person}
      kind="corner"
      speaking={call.isSpeaking(person)}
      video={call.canPlay(person)}
      onMenu={faceMenuHasParts(call.menuParts(person)) ? onMenu : undefined}
      // A thumbnail is itself the button that focuses its stream.
      button={!thumbnail}
      style={{ '--face': `${thumbnail ? THUMB_FACE_PX : TILE_FACE_PX}px` } as CSSProperties}
    />
  );
}
