// One person on the stage (R89, docs/93 §5.5, D14, D16): their camera when it
// is on and may play, else their initial. The same component is a bubble in
// the left column, a tile when nobody streams, and the small face riding a
// streamer's own tile or thumbnail; the stylesheet draws each from data-kind.
//
// It mounts a FaceVideo only while the picture should download (D20): never
// under What to show → None, never for a camera hidden "for you", never past
// the phone's face limit.

import type { CSSProperties, MouseEvent } from 'react';
import styles from './stage.module.css';
import voiceStyles from '../voice/voice.module.css';
import { MicOffIcon, ScreenIcon } from '../../../ui/Icons';
import { FaceVideo } from '../camera/FaceVideo';
import { useRoomCameraContext } from '../camera/RoomCamera';
import { initialOf, type StagePerson } from './stagePeople';

export type FaceKind = 'bubble' | 'tile' | 'corner';

export type FaceMenuOpener = (person: StagePerson, x: number, y: number) => void;

interface Props {
  person: StagePerson;
  kind: FaceKind;
  // From the local detection (voice/speaking.ts): a ring on a bubble, an
  // outline on a tile.
  speaking: boolean;
  // Focus only: the current speaker's bubble is the large one.
  large?: boolean;
  // A streamer standing beside their stream: a screen icon on the name.
  screen?: boolean;
  // Whether their camera may play here at all.
  video: boolean;
  // Stays when the chrome fades (Focus: the current speaker).
  keep?: boolean;
  // Opens the face's menu. Absent ⇒ the face has none and is not a control.
  onMenu?: FaceMenuOpener;
  // False on a thumbnail, which is itself the button that focuses its stream:
  // the face there takes a right-click but is no control of its own.
  button?: boolean;
  style?: CSSProperties;
}

export function Face({ person, kind, speaking, large = false, screen = false, video, keep = false, onMenu, button = true, style }: Props) {
  const facesOff = useRoomCameraContext()?.facesOff ?? false;
  const plays = person.camera && video && !facesOff && person.participantId !== null;
  const muted = person.voice?.muted ?? false;

  const openAt = (e: MouseEvent<HTMLElement>) => {
    if (!onMenu) return;
    e.preventDefault();
    e.stopPropagation();
    // A keyboard "click" has no position: open beside the face.
    const r = e.currentTarget.getBoundingClientRect();
    const keyboard = e.clientX === 0 && e.clientY === 0;
    onMenu(person, keyboard ? r.right : e.clientX, keyboard ? r.top : e.clientY);
  };

  const picture = (
    <>
      <span className={styles.initial} aria-hidden="true">
        {initialOf(person.name)}
      </span>
      {plays && (
        <span className={styles.video}>
          <FaceVideo participantId={person.participantId ?? undefined} name={person.name} />
        </span>
      )}
    </>
  );

  return (
    <div
      className={styles.face}
      style={style}
      data-testid="face"
      data-person={person.key}
      data-kind={kind}
      data-speaking={speaking ? 'true' : 'false'}
      data-large={large ? 'true' : undefined}
      data-video={plays ? 'true' : 'false'}
      data-keep={keep ? 'true' : undefined}
      onContextMenu={onMenu ? openAt : undefined}
    >
      {onMenu && button ? (
        <button type="button" className={styles.picture} aria-haspopup="menu" aria-label={person.name} onClick={openAt}>
          {picture}
        </button>
      ) : (
        <span className={styles.picture}>{picture}</span>
      )}
      {kind !== 'corner' && (
        <span className={styles.name} data-speaking={speaking ? 'true' : 'false'}>
          {screen && <ScreenIcon aria-hidden="false" aria-label="Streaming" />}
          {muted && <MicOffIcon aria-hidden="false" aria-label="Muted" />}
          <span className={styles.nameText}>{person.name}</span>
          {person.you && <span className={styles.you}>You</span>}
          {person.mumble && <span className={voiceStyles.mumbleMark}>Mumble</span>}
        </span>
      )}
    </div>
  );
}
