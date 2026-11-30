// Dragging one face (R89 CM10, docs/93 §5.5, D28, D29): a Focus face
// anywhere on the stage, a streamer's face anywhere on their own tile. The
// face follows the pointer through two custom properties on its element, so
// a drag re-renders nothing; the drop reports the box the face was let go
// at, in viewport coordinates, and the caller turns it into a spot.
//
// A press that moves less than DRAG_THRESHOLD_PX is a click: the face's menu
// opens as before. The click that ends a drag is swallowed.

import { useRef, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { DRAG_THRESHOLD_PX } from './useEdgeDrag';

export interface DropBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Options {
  enabled: boolean;
  onDrop: (box: DropBox) => void;
}

export interface FaceDragHandlers {
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
  onClickCapture: (e: MouseEvent<HTMLElement>) => void;
}

export function useFaceDrag({ enabled, onDrop }: Options): FaceDragHandlers {
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean; box: DropBox; target: Element } | null>(null);
  const swallowClick = useRef(false);

  const end = (el: HTMLElement) => {
    drag.current = null;
    el.style.removeProperty('--drag-dx');
    el.style.removeProperty('--drag-dy');
    delete el.dataset.dragging;
  };

  return {
    onPointerDown: (e) => {
      swallowClick.current = false;
      if (!enabled || e.button !== 0) return;
      // The face is the drag's; the tile or stage under it sees no press.
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      drag.current = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        moved: false,
        box: { left: r.left, top: r.top, width: r.width, height: r.height },
        target: e.target instanceof Element ? e.target : e.currentTarget,
      };
      // Captured on the press: a face is small, and a fast drag leaves it
      // before the first move arrives. On what was pressed, not on the
      // wrapper: a Focus wrapper takes no pointer events itself (it is larger
      // than its face), and Chrome delivers nothing to a capture target that
      // takes none. The events still bubble here.
      drag.current.target.setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (!d.moved) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        d.moved = true;
        e.currentTarget.dataset.dragging = 'true';
      }
      e.stopPropagation();
      e.currentTarget.style.setProperty('--drag-dx', `${dx}px`);
      e.currentTarget.style.setProperty('--drag-dy', `${dy}px`);
    },
    onPointerUp: (e) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      end(e.currentTarget);
      if (!d.moved) return;
      e.stopPropagation();
      swallowClick.current = true;
      onDrop({ ...d.box, left: d.box.left + e.clientX - d.x, top: d.box.top + e.clientY - d.y });
    },
    onPointerCancel: (e) => {
      if (drag.current) end(e.currentTarget);
    },
    onClickCapture: (e) => {
      if (!swallowClick.current) return;
      swallowClick.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}
