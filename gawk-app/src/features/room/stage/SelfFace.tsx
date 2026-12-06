// Your own circle (R91, docs/95 OD5, D9): the one place you see yourself in a
// room with cameras. Always in the stage's bottom-right corner, above the
// call bar, in every layout and on a phone; never among the tiles, in the
// column or on your own stream's tile (stagePeople.ts' placeFaces leaves you
// out). Your camera's picture when it is on, your initial otherwise; the
// chip reads "You" and carries your microphone's state, and the outline
// turns green while you talk.
//
// It never fades with the chrome (docs/93 D30, as every face): with the call
// bar faded (docs/95 OD7) it is the sign of whether the microphone is live.
// It has no menu and does not move.

import type { CSSProperties } from 'react';
import styles from './stage.module.css';
import { Face } from './Face';
import { SELF_SIDE_PX, selfFaceSize, type StagePerson } from './stagePeople';

interface Props {
  // You, as the stage knows you (in voice or with the camera on), or as the
  // room does.
  person: StagePerson;
  speaking: boolean;
  // The microphone is not live: muted, listening, or voice not connected.
  micOff: boolean;
  // A phone: above the phone's bar, on both pages.
  phone: boolean;
  // A side panel holds the right-hand column: the circle gives it room, as
  // the call bar does. On a phone, the bottom sheet is open instead.
  panel: boolean;
  raised: boolean;
  // How far the circle's box stands off the stage's bottom edge, in px
  // (clear of the footer, or of the lifted call bar). A phone's is the
  // stylesheet's.
  bottomPx: number;
  // How far up it steps for the stack above the call bar (a toast, the
  // listening line), where that stack reaches the corner: a phone, a narrow
  // stage. 0 elsewhere.
  liftPx?: number;
}

export function SelfFace({ person, speaking, micOff, phone, panel, raised, bottomPx, liftPx = 0 }: Props) {
  return (
    <div
      className={styles.selfFace}
      data-testid="self-face"
      data-phone={phone ? 'true' : undefined}
      data-panel={panel ? 'true' : 'false'}
      data-raised={raised ? 'true' : undefined}
      style={
        {
          '--bubble': `${selfFaceSize(phone)}px`,
          '--self-side': `${SELF_SIDE_PX}px`,
          '--self-bottom': `${bottomPx}px`,
          '--self-lift': `${liftPx}px`,
        } as CSSProperties
      }
    >
      <Face person={person} kind="bubble" speaking={speaking} video self={{ micOff }} />
    </div>
  );
}
