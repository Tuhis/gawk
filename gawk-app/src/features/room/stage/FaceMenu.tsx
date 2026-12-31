// A face's context menu (R89, docs/93 §5.6, OD4): what the voice roster row
// offers for the person (their volume, for you), "Hide camera for you", and
// in Grid and Fit the one switch that docks the streamers' faces to the side,
// and, for a face that was dragged, the way back to its default place (CM10).
// Not a ui/ContextMenu: that one holds only items, and this holds a slider.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import styles from './stage.module.css';
import menuStyles from '../../../ui/ContextMenu.module.css';
import { HIDE_CAMERA_LABEL, backToLabel, dockFacesLabel } from '../camera/cameraCopy';
import type { VoiceActions } from '../voice/useRoomVoice';
import { SpeakerVolumeControl } from '../voice/SpeakerVolumeControl';
import { useSpeakerVolume } from '../voice/useSpeakerVolume';
import type { FaceHome, FaceMenuParts, StagePerson } from './stagePeople';
import { BLOCK_PERSON_LABEL, REPORT_PERSON_LABEL } from '../../report/reportCopy';

// R100 (docs/103 §5.4, §5.6): Report (where the relay takes reports) and
// Block, on someone else's face.
export interface FaceSafety {
  onReport: (() => void) | null;
  onBlock: () => void;
}

// Distance kept from every viewport edge (ui/ContextMenu's).
const PAD = 8;

interface Props {
  person: StagePerson;
  parts: FaceMenuParts;
  // Viewport coordinates of the click that opened it.
  x: number;
  y: number;
  actions: VoiceActions;
  onToggleHidden: () => void;
  onToggleDocked: () => void;
  // CM10: a dragged face back to its default place.
  onBack: (home: FaceHome) => void;
  onClose: () => void;
  safety?: FaceSafety | null;
}

export function FaceMenu({ person, parts, x, y, actions, onToggleHidden, onToggleDocked, onBack, onClose, safety = null }: Props) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ x, y });
  const row = person.voice;
  const speakerVolume = useSpeakerVolume(row, actions);

  // Clamped into the viewport once its size is known.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPos({
      x: Math.max(PAD, Math.min(x, window.innerWidth - el.offsetWidth - PAD)),
      y: Math.max(PAD, Math.min(y, window.innerHeight - el.offsetHeight - PAD)),
    });
    el.focus();
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  const pick = (act: () => void) => () => {
    onClose();
    act();
  };

  return (
    <div
      ref={ref}
      className={[menuStyles.menu, styles.faceMenu].join(' ')}
      role="menu"
      aria-label={person.name}
      tabIndex={-1}
      data-testid="face-menu"
      style={{ left: pos.x, top: pos.y }}
      onContextMenu={(e) => {
        // The menu's own right-click is not the room's.
        e.preventDefault();
        e.stopPropagation();
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <span className={styles.faceMenuTitle}>{person.name}</span>
      {parts.volume && row && <SpeakerVolumeControl label={row.label} value={speakerVolume} />}
      {parts.cameraHidden !== null && (
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={parts.cameraHidden}
          className={[menuStyles.item, styles.faceMenuCheck].join(' ')}
          onClick={pick(onToggleHidden)}
        >
          {HIDE_CAMERA_LABEL}
        </button>
      )}
      {parts.docked !== null && (
        <button type="button" role="menuitem" className={menuStyles.item} onClick={pick(onToggleDocked)}>
          {dockFacesLabel(parts.docked)}
        </button>
      )}
      {parts.moved !== null && (
        <button type="button" role="menuitem" className={menuStyles.item} onClick={pick(() => onBack(parts.moved!))}>
          {backToLabel(parts.moved)}
        </button>
      )}
      {safety?.onReport && (
        <button type="button" role="menuitem" className={menuStyles.item} onClick={pick(safety.onReport)}>
          {REPORT_PERSON_LABEL}
        </button>
      )}
      {safety && (
        <button type="button" role="menuitem" className={menuStyles.item} onClick={pick(safety.onBlock)}>
          {BLOCK_PERSON_LABEL}
        </button>
      )}
    </div>
  );
}
