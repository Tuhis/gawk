// One person on the stage (R89, docs/93 §5.5, D14, D16): their camera when it
// is on and may play, else their initial. The same component is a bubble in
// the left column, a tile when nobody streams, and the small face riding a
// streamer's own tile or thumbnail; the stylesheet draws each from data-kind.
//
// It mounts a FaceVideo only while the picture should download (D20): never
// under What to show → None, never for a camera hidden "for you", never past
// the phone's face limit.
//
// Someone in voice listen-only (docs/95 OD15: the relay names them) is
// marked "Listening" instead of looking muted: a tag in a tile's top corner,
// a headphones icon on a circle's name chip. Your own circle is not marked
// this way; it shows this browser's own microphone state.

import { useRef, type CSSProperties, type MouseEvent } from 'react';
import { YouChip } from '../../../ui/Chips';
import styles from './stage.module.css';
import voiceStyles from '../voice/voice.module.css';
import { HeadphonesIcon, MicOffIcon, ScreenIcon } from '../../../ui/Icons';
import { LISTENING_MARK } from '../voice/voiceCopy';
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
  // A streamer standing beside their stream: a screen icon on the name.
  screen?: boolean;
  // Whether their camera may play here at all.
  video: boolean;
  // Opens the face's menu. Absent ⇒ the face has none and is not a control.
  // With it the face is a button everywhere, a Focus thumbnail's corner
  // included, so a keyboard user reaches every face's menu the same way.
  onMenu?: FaceMenuOpener;
  style?: CSSProperties;
  // The stage's bottom edge is this tile's: its name chip steps clear of the
  // footer and the call bar (stage.module.css).
  edgeBottom?: boolean;
  // The stage's top edge is this tile's: its Listening tag steps clear of
  // the header.
  edgeTop?: boolean;
  // Your own circle (SelfFace.tsx): the chip reads "You" instead of the
  // name, and the microphone mark is this browser's own state, not the
  // roster's word on it.
  self?: { micOff: boolean };
}

export function Face({ person, kind, speaking, screen = false, video, onMenu, style, edgeBottom = false, edgeTop = false, self }: Props) {
  const facesOff = useRoomCameraContext()?.facesOff ?? false;
  const plays = person.camera && video && !facesOff && person.participantId !== null;
  // Listening is said in place of muted (the bridge holds a listen-only
  // user self-muted): they hear you, they have not turned a microphone on.
  const listening = !self && (person.voice?.listening ?? false);
  const muted = self ? self.micOff : (person.voice?.muted ?? false) && !listening;

  // What pressed the face last: a click from a mouse's left button does not
  // open the menu (owner, 2026-12-06: an edge-to-edge tile made every click
  // on the stage open someone's volume). The menu is a context menu
  // (docs/93 §5.6): the right button, a long press, or Enter and Space.
  const pressedBy = useRef<string | null>(null);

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
      data-edge-bottom={edgeBottom ? 'true' : undefined}
      data-edge-top={edgeTop ? 'true' : undefined}
      data-listening={listening ? 'true' : undefined}
      data-video={plays ? 'true' : 'false'}
      // Your own preview, wherever it is drawn: the corner circle or the one
      // on your own screen. There is exactly one (docs/95 OD18).
      data-self={self ? 'true' : undefined}
      onContextMenu={onMenu ? openAt : undefined}
    >
      {onMenu ? (
        <button
          type="button"
          className={styles.picture}
          aria-haspopup="menu"
          aria-label={person.name}
          onPointerDown={(e) => {
            pressedBy.current = e.pointerType || null;
          }}
          onClick={(e) => {
            const by = pressedBy.current;
            pressedBy.current = null;
            // Enter and Space: a click no pointer made. Decided by detail
            // alone: a right click, a long press or a drag leaves a press
            // recorded with no click after it to clear it.
            const keyboard = e.detail === 0;
            // A touch screen has no right button, so a tap opens it, except
            // on a tile: that fills the stage, and a tap there is a tap on
            // the stage (a long press still opens it).
            const touchTap = (by === 'touch' || by === 'pen') && kind !== 'tile';
            if (keyboard || touchTap) {
              openAt(e);
              return;
            }
            // Not a click on what the face sits on (a stream's tile) either.
            e.stopPropagation();
          }}
          // On a thumbnail the face sits inside the thumbnail's own button,
          // whose Enter and Space focus the stream: they are this button's.
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
          }}
        >
          {picture}
        </button>
      ) : (
        // Named where the chip does not say who it is (your own circle).
        <span className={styles.picture} role={self ? 'img' : undefined} aria-label={self ? person.name : undefined}>
          {picture}
        </span>
      )}
      {kind === 'tile' && listening && (
        <span className={styles.tag} data-testid="face-listening">
          <HeadphonesIcon />
          {LISTENING_MARK}
        </span>
      )}
      {kind !== 'corner' && (
        <span className={styles.name} data-speaking={speaking ? 'true' : 'false'}>
          {screen && <ScreenIcon aria-hidden="false" aria-label="Streaming" />}
          {muted && <MicOffIcon aria-hidden="false" aria-label="Muted" />}
          {kind === 'bubble' && listening && <HeadphonesIcon aria-hidden="false" aria-label={LISTENING_MARK} />}
          {!self && <span className={styles.nameText}>{person.name}</span>}
          {(self || person.you) && <YouChip />}
          {person.mumble && <span className={voiceStyles.mumbleMark}>Mumble</span>}
        </span>
      )}
    </div>
  );
}
