// The people on the stage who are not riding a stream (R89, docs/93 §5.5):
// tiles in a grid while nobody streams (canvas C3), bubbles in a column once
// somebody does (C, C2, C4). One list in both shapes, each person keyed by
// who they are, so the change between the shapes moves the same elements —
// a face keeps its media session through it — and is the one animated moment
// of the layout.

import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from 'react';
import styles from './stage.module.css';
import { moreFacesLabel } from '../camera/cameraCopy';
import { Face, type FaceMenuOpener } from './Face';
import type { FacesSide } from './facePrefs';
import {
  BUBBLE_PX,
  COLUMN_GAP_PX,
  SPEAKER_BUBBLE_PX,
  currentSpeaker,
  splitOverflow,
  type ColumnFace,
  type StagePerson,
} from './stagePeople';
import { useEdgeDrag } from './useEdgeDrag';

export type PeopleShape = 'tiles' | 'bubbles';

// How long tiles take to become bubbles, and back.
export const SHAPE_CHANGE_MS = 320;

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

// Tiles ⇄ bubbles, animated: each person's element is moved from where it
// was to where the new shape puts it (first-last-invert-play). Under
// prefers-reduced-motion the change is instant. Every other change of the
// list (someone joins, a speaker grows) is left to the stylesheet.
function useShapeChange(ref: RefObject<HTMLElement | null>, shape: PeopleShape): void {
  const before = useRef<{ shape: PeopleShape; rects: Map<string, DOMRect> }>({ shape, rects: new Map() });
  // After every render: the positions have to be the ones just before the
  // shape changes, whatever re-rendered last.
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const changed = before.current.shape !== shape;
    const animate = changed && !reducedMotion();
    const rects = new Map<string, DOMRect>();
    for (const el of root.querySelectorAll<HTMLElement>('[data-person]')) {
      const key = el.dataset.person ?? '';
      const now = el.getBoundingClientRect();
      rects.set(key, now);
      const was = before.current.rects.get(key);
      if (!animate || !was || typeof el.animate !== 'function') continue;
      const sx = now.width > 0 ? was.width / now.width : 1;
      const sy = now.height > 0 ? was.height / now.height : 1;
      el.animate(
        [
          { transformOrigin: 'top left', transform: `translate(${was.left - now.left}px, ${was.top - now.top}px) scale(${sx}, ${sy})` },
          { transformOrigin: 'top left', transform: 'none' },
        ],
        { duration: SHAPE_CHANGE_MS, easing: 'ease' },
      );
    }
    before.current = { shape, rects };
  });
}

interface Props {
  faces: ColumnFace[];
  shape: PeopleShape;
  // Focus: the speaker's bubble is the large one and stays when the chrome
  // fades, and the column can be dragged to the other edge.
  focus: boolean;
  side: FacesSide;
  // A side panel holds the right-hand column; the stage gave it the room.
  panel: boolean;
  chromeHidden: boolean;
  // How many places the column has (stagePeople.ts' columnCapacity).
  capacity: number;
  isSpeaking: (person: StagePerson) => boolean;
  // Their camera may play: not hidden "for you".
  canPlay: (person: StagePerson) => boolean;
  hasMenu: (person: StagePerson) => boolean;
  onMenu: FaceMenuOpener;
  // The "+N" bubble opens the People panel.
  onMore: () => void;
  onSide: (side: FacesSide) => void;
}

export function StagePeople({
  faces,
  shape,
  focus,
  side,
  panel,
  chromeHidden,
  capacity,
  isSpeaking,
  canPlay,
  hasMenu,
  onMenu,
  onMore,
  onSide,
}: Props) {
  const listRef = useRef<HTMLDivElement | null>(null);
  useShapeChange(listRef, shape);
  const bubbles = shape === 'bubbles';
  const drag = useEdgeDrag({ enabled: bubbles && focus, cssVar: '--drag-x', onDrop: onSide });

  const speaks = (f: ColumnFace) => isSpeaking(f.person);
  const { visible, hidden } = splitOverflow(faces, capacity, speaks);
  const speaker = bubbles && focus ? currentSpeaker(visible, speaks) : null;
  const cols = Math.max(1, Math.ceil(Math.sqrt(visible.length + (hidden.length > 0 ? 1 : 0))));

  if (faces.length === 0) return null;
  return (
    <div
      className={styles.people}
      data-testid="stage-people"
      data-shape={shape}
      data-side={bubbles && focus ? side : 'left'}
      data-panel={panel ? 'true' : 'false'}
      // Idle fades what floats over a stream: the Focus column. The Grid and
      // Fit gutter covers no stream, and neither do tiles (docs/93 §5.5).
      data-chrome={chromeHidden && bubbles && focus ? 'hidden' : undefined}
      style={
        {
          '--bubble': `${BUBBLE_PX}px`,
          '--speaker-bubble': `${SPEAKER_BUBBLE_PX}px`,
          '--column-gap': `${COLUMN_GAP_PX}px`,
          '--cols': cols,
        } as CSSProperties
      }
    >
      <div ref={listRef} className={styles.list} role="group" aria-label="In the call" {...drag}>
        {visible.map(({ person, screen }) => (
          <Face
            key={person.key}
            person={person}
            kind={bubbles ? 'bubble' : 'tile'}
            speaking={isSpeaking(person)}
            large={speaker?.person.key === person.key}
            keep={speaker?.person.key === person.key}
            screen={screen}
            video={canPlay(person)}
            onMenu={hasMenu(person) ? onMenu : undefined}
          />
        ))}
        {hidden.length > 0 && (
          <button
            type="button"
            className={styles.more}
            data-testid="face-more"
            data-kind={bubbles ? 'bubble' : 'tile'}
            aria-label={moreFacesLabel(hidden.length)}
            onClick={onMore}
          >
            +{hidden.length}
          </button>
        )}
      </div>
    </div>
  );
}
