// A bottom sheet's drag (mobile review F7), the way iOS and Material sheets
// move: the grabber follows a finger, a pull down past CLOSE_PX closes the
// sheet, a pull up past EXPAND_PX raises it to its tall position (and down
// from there, back to the medium one), and a tap on the grabber toggles the
// two. Anything shorter springs back.

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

export const CLOSE_PX = 80;
export const EXPAND_PX = 50;

export type SheetMove = 'close' | 'expand' | 'collapse' | 'toggle' | 'stay';

// What a released drag of `dy` px (down is positive) does to a sheet that is
// or isn't expanded. Under the tap slop it is a tap.
export function sheetMove(dy: number, expanded: boolean): SheetMove {
  if (Math.abs(dy) < 6) return 'toggle';
  if (dy >= CLOSE_PX) return expanded ? 'collapse' : 'close';
  if (dy <= -EXPAND_PX) return expanded ? 'stay' : 'expand';
  return 'stay';
}

export function useSheetDrag(onClose: () => void) {
  const [expanded, setExpanded] = useState(false);
  const [offset, setOffset] = useState(0);
  const drag = useRef<{ id: number; y0: number } | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  const handlers = {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      drag.current = { id: e.pointerId, y0: e.clientY };
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      // Up moves the sheet only a little (it resists), down follows the finger.
      const dy = e.clientY - d.y0;
      setOffset(dy > 0 ? dy : dy / 3);
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      drag.current = null;
      setOffset(0);
      const move = sheetMove(e.clientY - d.y0, expanded);
      if (move === 'close') onCloseRef.current();
      else if (move === 'expand') setExpanded(true);
      else if (move === 'collapse') setExpanded(false);
      else if (move === 'toggle') setExpanded((x) => !x);
    },
    onPointerCancel: () => {
      drag.current = null;
      setOffset(0);
    },
  };

  const toggle = () => setExpanded((x) => !x);

  return { expanded, offset, handlers, toggle };
}
