import { useEffect, useRef } from 'react';

// Escape closes the panel opened last (audit F9, P3): every side panel,
// sheet and stats card registers here while open, so Esc behaves the same on
// every screen and peels them off one at a time. A popover or menu inside a
// panel handles its own Escape first and calls preventDefault, which this
// respects, so one press closes the popover and not the panel under it.
type Closer = { current: () => void };

const stack: Closer[] = [];

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented || stack.length === 0) return;
  e.preventDefault();
  stack[stack.length - 1].current();
}

export function useEscape(open: boolean, onClose: () => void): void {
  const ref = useRef(onClose);
  useEffect(() => {
    ref.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const closer: Closer = { current: () => ref.current() };
    stack.push(closer);
    if (stack.length === 1) window.addEventListener('keydown', onKeyDown);
    return () => {
      const i = stack.indexOf(closer);
      if (i >= 0) stack.splice(i, 1);
      if (stack.length === 0) window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);
}
