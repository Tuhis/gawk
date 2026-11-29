// Dragging a Focus column to the other edge (R89, docs/93 §5.5 "Dragging"):
// the face column to the right, or the thumbnails to the left, for a game
// whose HUD sits under the default edge. The handlers go on the container;
// what is dragged follows the pointer through a CSS custom property, so a
// drag re-renders nothing, and the drop reports the half of the stage it
// ended in.

import { useRef, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { FacesSide } from './facePrefs';

// A press that moves less than this is a click, not a drag.
export const DRAG_THRESHOLD_PX = 8;

interface Options {
  enabled: boolean;
  // The custom property, set on the container, that carries the offset in px.
  cssVar: string;
  // Narrows the drag to presses on part of the container (the thumbnails on
  // the stage). Absent ⇒ a press anywhere in it.
  match?: (target: Element) => boolean;
  // The half of the stage the pointer was let go in.
  onDrop: (half: FacesSide) => void;
}

export interface EdgeDragHandlers {
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
  onClickCapture: (e: MouseEvent<HTMLElement>) => void;
}

export function useEdgeDrag({ enabled, cssVar, match, onDrop }: Options): EdgeDragHandlers {
  const drag = useRef<{ id: number; startX: number; moved: boolean } | null>(null);
  // The click that ends a drag belongs to the drag, not to what is under it.
  const swallowClick = useRef(false);

  const end = (el: HTMLElement) => {
    drag.current = null;
    el.style.removeProperty(cssVar);
    delete el.dataset.dragging;
  };

  return {
    onPointerDown: (e) => {
      swallowClick.current = false;
      if (!enabled || e.button !== 0) return;
      if (match && !(e.target instanceof Element && match(e.target))) return;
      drag.current = { id: e.pointerId, startX: e.clientX, moved: false };
    },
    onPointerMove: (e) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      const dx = e.clientX - d.startX;
      if (!d.moved) {
        if (Math.abs(dx) < DRAG_THRESHOLD_PX) return;
        d.moved = true;
        e.currentTarget.dataset.dragging = 'true';
        // From here on the pointer is the drag's, wherever it goes.
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
      e.currentTarget.style.setProperty(cssVar, `${dx}px`);
    },
    onPointerUp: (e) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      const el = e.currentTarget;
      const moved = d.moved;
      end(el);
      if (!moved) return;
      swallowClick.current = true;
      const area = (el.offsetParent ?? el.parentElement ?? el).getBoundingClientRect();
      const width = area.width > 0 ? area.width : window.innerWidth;
      onDrop(e.clientX - area.left > width / 2 ? 'right' : 'left');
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
