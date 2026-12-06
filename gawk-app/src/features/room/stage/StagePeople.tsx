// The people on the stage who are not riding a stream (R89, docs/93 §5.5):
// tiles in a grid while nobody streams (canvas C3), bubbles in a column once
// somebody does (C, C2, C4). One list in both shapes, each person keyed by
// who they are, so the change between the shapes moves the same elements —
// a face keeps its media session through it — and is the one animated moment
// of the layout.
//
// In Focus each bubble can be dragged anywhere on the stage (CM10, D28): it
// leaves the column and sits where it was let go, snapped to an edge near
// one, and never on another face, the column or the thumbnails
// (faceSpots.ts' resolver). Nothing here fades when the pointer rests (D30).
//
// With several screens all shown (docs/95 OD17) the bubbles are the same
// ones, dragged the same way; only the places of the ones nobody dragged
// differ: where the screens leave room (screenFaces.ts).

import { useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react';
import styles from './stage.module.css';
import { moreFacesLabel } from '../camera/cameraCopy';
import { useElementSize } from '../../../lib/useElementSize';
import { Face, type FaceMenuOpener } from './Face';
import type { FacesSide, NamedSpot } from './facePrefs';
import { COLUMN_SIDE_PX, NAME_CHIP_PX, columnSlots, focusGeometry, resolveSpots, snapSpot, type Rect, type Spot } from './faceSpots';
import { screenFaceSlots, type ScreenFacesPlan } from './screenFaces';
import {
  COLUMN_GAP_PX,
  COLUMN_TOP_PX,
  THUMB_HEIGHT_PX,
  THUMB_WIDTH_PX,
  splitOverflow,
  type ColumnFace,
  type StagePerson,
} from './stagePeople';
import { useFaceDrag, type DropBox } from './useFaceDrag';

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
// list (someone joins) is left to the stylesheet.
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
  // Focus: every bubble can be dragged anywhere on the stage.
  focus: boolean;
  side: FacesSide;
  // A side panel holds the right-hand column; the stage gave it the room.
  panel: boolean;
  // How many places the column has (stagePeople.ts' columnCapacity).
  capacity: number;
  // A bubble's size: Focus's grows with the stage (D27). One size, whoever
  // speaks (docs/95 D9).
  bubblePx: number;
  // Your own circle in the corner (SelfFace.tsx), which no dragged face is
  // placed on: its size and how far it stands off the right and the bottom.
  self?: { size: number; right: number; bottom: number };
  // Focus: where dragged faces sit (by nickname, in the order placed), the
  // thumbnails beside the stream and the bottom band the call bar may lift.
  spots: readonly NamedSpot[];
  thumbs: number;
  bottomBand: number;
  onSpot: (person: StagePerson, spot: Spot) => void;
  isSpeaking: (person: StagePerson) => boolean;
  // Their camera may play: not hidden "for you".
  canPlay: (person: StagePerson) => boolean;
  hasMenu: (person: StagePerson) => boolean;
  onMenu: FaceMenuOpener;
  // The "+N" bubble opens the People panel.
  onMore: () => void;
  // Several screens, all shown: where the bubbles nobody dragged stand, and
  // how many places that has. Null until the stage is measured (the Focus
  // column meanwhile); absent in every other layout.
  screens?: ScreenFacesPlan | null;
  // What else no dragged face is placed on: the big screen's own sharer's
  // face (docs/95 OD19).
  avoid?: readonly Rect[];
}

// Every face sits in one of these, in every shape, so a face that is dragged
// out of the column (or a layout switch) moves its element instead of
// remounting it and its camera. Outside Focus the stylesheet makes it
// layout-transparent (display: contents) and the drag is off.
function DragFace({ enabled, onDrop, box, children }: { enabled: boolean; onDrop: (box: DropBox) => void; box?: Rect; children: ReactNode }) {
  const drag = useFaceDrag({ enabled, onDrop });
  return (
    <div
      className={styles.drag}
      data-testid="face-drag"
      data-free={box ? 'true' : undefined}
      style={box ? { left: box.x, top: box.y, width: box.w, height: box.h } : undefined}
      {...drag}
    >
      {children}
    </div>
  );
}

const MORE = '+more';

export function StagePeople({
  faces,
  shape,
  focus,
  side,
  panel,
  capacity: columnCapacity,
  bubblePx,
  self,
  spots,
  thumbs,
  bottomBand,
  onSpot,
  isSpeaking,
  canPlay,
  hasMenu,
  onMenu,
  onMore,
  screens,
  avoid,
}: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  useShapeChange(listRef, shape);
  const bubbles = shape === 'bubbles';
  const free = bubbles && (focus || screens !== undefined);
  // The column's places: the stage's height's in Focus, the plan's beside
  // several screens.
  const capacity = screens ? screens.capacity : columnCapacity;
  // Measured only while the root is drawn: the hook reads the ref when it is
  // enabled, so a root that mounts later (an empty column first) is observed.
  const size = useElementSize(rootRef, free && faces.length > 0);

  const speaks = (f: ColumnFace) => isSpeaking(f.person);
  // Focus: who was dragged out of the column, in the order they were placed.
  // A spot is by name, and a native Mumble user can share a gawk nickname:
  // the first face with that name takes the spot, any other stays in the
  // column.
  const byKey = new Map<string, ColumnFace>();
  for (const f of faces) if (!byKey.has(f.person.name)) byKey.set(f.person.name, f);
  const wanted = free ? spots.filter((s) => byKey.has(s.name)) : [];
  const wantedFaces = new Set(wanted.map((s) => byKey.get(s.name)));
  const inColumn = faces.filter((f) => !wantedFaces.has(f));
  const firstSplit = splitOverflow(inColumn, capacity, speaks);
  const places = firstSplit.visible.length + (firstSplit.hidden.length > 0 ? 1 : 0);
  // Beside several screens: the places of the bubbles nobody dragged, and
  // the box around them, which no dragged face is placed on.
  const planned = screens ? screenFaceSlots(screens, places) : null;
  const plannedKey = planned ? planned.map((r) => `${r.x},${r.y}`).join('|') : '';
  const focusGeom = useMemo(
    () =>
      focusGeometry({
        width: size.width,
        height: size.height,
        bubble: bubblePx,
        side,
        columnPlaces: places,
        thumbs,
        thumbWidth: THUMB_WIDTH_PX,
        thumbHeight: THUMB_HEIGHT_PX,
        topBand: COLUMN_TOP_PX,
        bottomBand,
        columnGap: COLUMN_GAP_PX,
        self,
      }),
    // `self` is rebuilt every render; its content is the three numbers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [size.width, size.height, bubblePx, side, places, thumbs, bottomBand, self?.size, self?.right, self?.bottom],
  );
  const geometry = useMemo(() => {
    if (!planned) return focusGeom;
    if (planned.length === 0) return { ...focusGeom, column: null };
    const x0 = Math.min(...planned.map((r) => r.x));
    const y0 = Math.min(...planned.map((r) => r.y));
    const x1 = Math.max(...planned.map((r) => r.x + r.w));
    const y1 = Math.max(...planned.map((r) => r.y + r.h));
    return { ...focusGeom, column: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 + NAME_CHIP_PX } };
    // planned is rebuilt every render; its content is plannedKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusGeom, plannedKey]);
  const avoidKey = (avoid ?? []).map((r) => `${r.x},${r.y},${r.w}`).join('|');
  const spotsKey = wanted.map((s) => `${s.name}:${s.x}:${s.y}`).join('|');
  const resolved = useMemo(
    () =>
      resolveSpots(
        wanted.map((s) => ({ key: s.name, spot: s })),
        geometry.box,
        geometry.area,
        [geometry.column, geometry.thumbs, geometry.self, ...(avoid ?? [])].filter((r): r is Rect => r !== null),
      ),
    // wanted and avoid are rebuilt every render; their content is the keys.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [spotsKey, geometry, avoidKey],
  );
  // A face with no room left on the stage stands in the column for now.
  const placed: { face: ColumnFace; box: Rect }[] = [];
  const homeless: ColumnFace[] = [];
  for (const s of wanted) {
    const f = byKey.get(s.name)!;
    const box = resolved.get(s.name) ?? null;
    if (box) placed.push({ face: f, box });
    else homeless.push(f);
  }
  const { visible, hidden } = homeless.length > 0 ? splitOverflow([...inColumn, ...homeless], capacity, speaks) : firstSplit;
  const cells = visible.length + (hidden.length > 0 ? 1 : 0);
  const cols = Math.max(1, Math.ceil(Math.sqrt(cells)));
  // Tiles: the first cell of the bottom row. From there on a tile's name
  // chip steps clear of the footer and the call bar.
  const bottomRowFrom = (Math.ceil(cells / cols) - 1) * cols;
  // Focus: the column's places, by who is in each (the "+N" last).
  const slots = new Map<string, Rect>();
  if (free) {
    const order = [...visible.map((f) => f.person.key), ...(hidden.length > 0 ? [MORE] : [])];
    // docs/95 D9: every place is one size, so nothing moves when the
    // speaker changes.
    const heights = order.map(() => bubblePx);
    const x = side === 'left' ? COLUMN_SIDE_PX : size.width - COLUMN_SIDE_PX - bubblePx;
    const boxes = screens ? screenFaceSlots(screens, order.length) : columnSlots(heights, x, bubblePx, size.height, COLUMN_GAP_PX);
    boxes.forEach((r, i) => slots.set(order[i], r));
  }

  // A face let go: its box's top left, from the centre of what was dragged,
  // relative to the stage, snapped into the area.
  const dropAt = (person: StagePerson) => (box: DropBox) => {
    const root = rootRef.current?.getBoundingClientRect();
    const cx = box.left + box.width / 2 - (root?.left ?? 0);
    const cy = box.top + box.height / 2 - (root?.top ?? 0);
    onSpot(person, snapSpot(cx - geometry.box.w / 2, cy - geometry.box.w / 2, geometry.box, geometry.area));
  };

  const face = ({ person, screen }: ColumnFace, edgeBottom = false, edgeTop = false) => (
    <Face
      key={person.key}
      person={person}
      kind={bubbles ? 'bubble' : 'tile'}
      speaking={isSpeaking(person)}
      edgeBottom={edgeBottom}
      edgeTop={edgeTop}
      screen={screen}
      video={canPlay(person)}
      onMenu={hasMenu(person) ? onMenu : undefined}
    />
  );

  if (faces.length === 0) return null;
  return (
    <div
      ref={rootRef}
      className={styles.people}
      data-testid="stage-people"
      data-shape={shape}
      data-side={free ? side : 'left'}
      data-free={free ? 'true' : undefined}
      data-panel={panel ? 'true' : 'false'}
      style={
        {
          '--bubble': `${bubblePx}px`,
          '--column-gap': `${COLUMN_GAP_PX}px`,
          '--cols': cols,
        } as CSSProperties
      }
    >
      <div ref={listRef} className={styles.list} role="group" aria-label="In the call">
        {[
          // One array, so a face moving between the column and its own spot
          // keeps its element (keys are per array).
          ...visible.map((f, i) => (
            <DragFace key={f.person.key} enabled={free} onDrop={dropAt(f.person)} box={free ? slots.get(f.person.key) : undefined}>
              {face(f, !bubbles && i >= bottomRowFrom, !bubbles && i < cols)}
            </DragFace>
          )),
          ...placed.map(({ face: f, box }) => (
            <DragFace key={f.person.key} enabled onDrop={dropAt(f.person)} box={{ ...box, h: box.w }}>
              {face(f)}
            </DragFace>
          )),
        ]}
        {hidden.length > 0 && (
          <DragFace enabled={false} onDrop={() => {}} box={free ? slots.get(MORE) : undefined}>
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
          </DragFace>
        )}
      </div>
    </div>
  );
}
