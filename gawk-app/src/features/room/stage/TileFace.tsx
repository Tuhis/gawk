// The streamer's face on their own stream (R89, docs/93 §5.5, D15): 72 px in
// the bottom left of their tile in Grid and Fit, and on the corner of their
// thumbnail in Focus. Null when nobody rides the stream: a streamer with no
// camera has no bubble there, their name chip is enough.

import type { CSSProperties, ReactNode } from 'react';
import { Face, type FaceMenuOpener } from './Face';
import { THUMB_FACE_PX, TILE_FACE_PX, faceMenuHasParts, type StagePerson } from './stagePeople';
import type { CallStage } from './useCallStage';

interface Options {
  // The face's size, where it is not the design's desktop one (a phone).
  sizePx?: number;
  // Whose camera may play, where something besides "Hide camera for you"
  // decides it (the phone's face limit).
  plays?: (person: StagePerson) => boolean;
}

export function tileFace(
  call: CallStage,
  broadcastId: string,
  thumbnail: boolean,
  onMenu: FaceMenuOpener,
  { sizePx, plays }: Options = {},
): ReactNode {
  const person = call.placement.onStream.get(broadcastId);
  if (!person) return undefined;
  return (
    <Face
      person={person}
      kind="corner"
      speaking={call.isSpeaking(person)}
      video={(plays ?? call.canPlay)(person)}
      onMenu={faceMenuHasParts(call.menuParts(person)) ? onMenu : undefined}
      // A thumbnail is itself the button that focuses its stream.
      button={!thumbnail}
      style={{ '--face': `${sizePx ?? (thumbnail ? THUMB_FACE_PX : TILE_FACE_PX)}px` } as CSSProperties}
    />
  );
}
