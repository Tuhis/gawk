// Where a streamer's face sits on their tile (R89 CM10, docs/93 D29): a spot
// in the tile's face area (RoomTile's .tileFace, the tile less the bands its
// chrome steps out of), dragged within it and never out of it.

import { useRef, type CSSProperties, type ReactNode } from 'react';
import styles from './stage.module.css';
import { snapSpot, type Spot } from './faceSpots';
import { useFaceDrag, type DropBox } from './useFaceDrag';

interface SpotProps {
  spot: Spot;
  // The face is where it starts, not where someone dragged it: on a screen
  // too narrow for its label and the face side by side, it stands under the
  // label (stage.module.css).
  home?: boolean;
  // CSS for the face's width and height.
  size: string;
  movable: boolean;
  onSpot: (spot: Spot) => void;
  children: ReactNode;
}

export function TileFaceSpot({ spot, home = false, size, movable, onSpot, children }: SpotProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const drag = useFaceDrag({
    enabled: movable,
    onDrop: (box: DropBox) => onSpot(spotIn(box, ref.current?.parentElement ?? null)),
  });
  return (
    <div
      ref={ref}
      className={styles.tileSpot}
      data-testid="tile-face-spot"
      data-movable={movable ? 'true' : undefined}
      data-home={home ? 'true' : undefined}
      data-x={spot.x}
      data-y={spot.y}
      style={{ '--face': size, '--fx': spot.x, '--fy': spot.y } as CSSProperties}
      {...drag}
    >
      {children}
    </div>
  );
}

function spotIn(box: DropBox, area: HTMLElement | null): Spot {
  const r = area?.getBoundingClientRect();
  return snapSpot(box.left, box.top, { w: box.width, h: box.height }, {
    x: r?.left ?? 0,
    y: r?.top ?? 0,
    w: r?.width ?? 0,
    h: r?.height ?? 0,
  });
}
