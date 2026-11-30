// The streamer's face on their own stream (R89, docs/93 §5.5, D15): on their
// tile in Grid and Fit, and on the corner of their thumbnail in Focus. Null
// when nobody rides the stream: a streamer with no camera has no bubble
// there, their name chip is enough.
//
// On a tile (CM10) the face grows with the tile (D27), starts in the bottom
// left and can be dragged anywhere on that tile, never off it (D29): the tile
// is the only place that person's face goes. Where it was let go is
// remembered per room, by nickname. A thumbnail's face stays in its corner.

import type { ReactNode } from 'react';
import { Face, type FaceMenuOpener } from './Face';
import type { Spot } from './faceSpots';
import { THUMB_FACE_PX, faceMenuHasParts, tileFaceCss, type StagePerson } from './stagePeople';
import { TileFaceSpot } from './TileFaceSpot';
import type { CallStage } from './useCallStage';

interface Options {
  // The face's size, where it is not the design's desktop one (a phone).
  sizePx?: number;
  // Whose camera may play, where something besides "Hide camera for you"
  // decides it (the phone's face limit).
  plays?: (person: StagePerson) => boolean;
}

// Where a tile's face starts: the bottom left. A thumbnail's: the top right.
const TILE_FACE_HOME: Spot = { x: 0, y: 1 };
const THUMB_FACE_HOME: Spot = { x: 1, y: 0 };

export function tileFace(
  call: CallStage,
  broadcastId: string,
  thumbnail: boolean,
  onMenu: FaceMenuOpener,
  { sizePx, plays }: Options = {},
): ReactNode {
  const person = call.placement.onStream.get(broadcastId);
  if (!person) return undefined;
  // Only a desktop tile's face moves; a thumbnail is a button for its stream.
  const movable = !thumbnail && sizePx === undefined;
  const stored = movable ? call.tileSpots.find((s) => s.name === person.name) : undefined;
  return (
    <TileFaceSpot
      spot={stored ?? (thumbnail ? THUMB_FACE_HOME : TILE_FACE_HOME)}
      size={sizePx !== undefined ? `${sizePx}px` : thumbnail ? `${THUMB_FACE_PX}px` : tileFaceCss()}
      movable={movable}
      onSpot={(spot) => call.setSpot('tile', person, spot)}
    >
      <Face
        person={person}
        kind="corner"
        speaking={call.isSpeaking(person)}
        video={(plays ?? call.canPlay)(person)}
        onMenu={faceMenuHasParts(call.menuParts(person)) ? onMenu : undefined}
      />
    </TileFaceSpot>
  );
}
