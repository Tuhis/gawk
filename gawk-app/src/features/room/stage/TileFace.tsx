// The streamer's face on their own stream (R89, docs/93 §5.5, D15): on their
// tile in Grid and Fit, and on the corner of their thumbnail in Focus. Null
// when nobody rides the stream: a streamer with no camera has no bubble
// there, their name chip is enough.
//
// On a tile, and on the big screen (docs/95 OD19), the face grows with the
// screen (D27), starts in the top right of the picture and can be dragged
// anywhere on that screen, never off it (D29): the tile
// is the only place that person's face goes. Where it was let go is
// remembered per room, by nickname. A thumbnail's face stays in its corner.
//
// Your own screen carries your own preview the same way (docs/95 OD18): the
// same place, size and drag, drawn as your corner circle is (the "You" chip,
// your microphone's state), with no menu. The room view then draws no corner
// circle: you are on the stage once.

import type { CSSProperties, ReactNode } from 'react';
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
  // You, when your own preview rides this stream (the caller decides: the
  // stage's `selfStream`, or a phone's one screen being yours).
  self?: { person: StagePerson; micOff: boolean } | null;
}

// Where a face starts on its screen, big, one of several or a thumbnail: the
// top right of the picture (docs/95 OD19; it was the bottom left on a tile).
// The left edge is the floating circles', the top left the screen's label,
// the bottom the call bar's.
const TILE_FACE_HOME: Spot = { x: 1, y: 0 };
const THUMB_FACE_HOME: Spot = { x: 1, y: 0 };

export function tileFace(
  call: CallStage,
  broadcastId: string,
  thumbnail: boolean,
  onMenu: FaceMenuOpener,
  { sizePx, plays, self }: Options = {},
): ReactNode {
  if (self) {
    const movable = !thumbnail && sizePx === undefined;
    const stored = movable ? call.tileSpots.find((s) => s.name === self.person.name) : undefined;
    return (
      <TileFaceSpot
        spot={stored ?? TILE_FACE_HOME}
        home={!stored}
        size={sizePx !== undefined ? `${sizePx}px` : tileFaceCss()}
        movable={movable}
        onSpot={(spot) => call.setSpot('tile', self.person, spot)}
      >
        <Face
          person={self.person}
          kind="bubble"
          speaking={call.isSpeaking(self.person)}
          video
          self={{ micOff: self.micOff }}
          // A bubble as large as a sharer's face on a tile.
          style={{ '--bubble': 'var(--face)' } as CSSProperties}
        />
      </TileFaceSpot>
    );
  }
  const person = call.placement.onStream.get(broadcastId);
  if (!person) return undefined;
  // Only a desktop tile's face moves; a thumbnail is a button for its stream.
  const movable = !thumbnail && sizePx === undefined;
  const stored = movable ? call.tileSpots.find((s) => s.name === person.name) : undefined;
  return (
    <TileFaceSpot
      spot={stored ?? (thumbnail ? THUMB_FACE_HOME : TILE_FACE_HOME)}
      home={!stored && !thumbnail}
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
