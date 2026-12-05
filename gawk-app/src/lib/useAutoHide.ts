import { useEffect, useRef, useState } from 'react';

// What a tap may land on without hiding the controls: the controls
// themselves, and any menu, panel or prompt over the stage.
const INTERACTIVE = 'button, a, input, select, textarea, label, [role="menu"], [role="dialog"], [role="slider"], [role="complementary"]';

// Auto-hiding UI chrome. Returns whether controls should be
// visible: true on mount and after any pointer/key activity, false after
// `idleMs` of inactivity. When `enabled` is false (e.g. an overlay is up, or
// the viewer isn't actively watching) it stays visible and no timer runs.
//
// `tapToHide` (mobile review F12): a touch tap on the stage while the
// controls show hides them at once, as in YouTube's player, instead of
// waiting out the timer. A tap on a control, a menu or a panel never does.
export function useAutoHide(idleMs: number, enabled = true, opts: { tapToHide?: boolean } = {}): boolean {
  const [visible, setVisible] = useState(true);
  // Mirrors `visible` for the listeners; every write below sets both.
  const visibleRef = useRef(true);
  const timerRef = useRef<number | null>(null);
  const tapToHide = opts.tapToHide === true;

  useEffect(() => {
    if (!enabled) {
      visibleRef.current = true;
      setVisible(true);
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      return;
    }

    const reveal = () => {
      visibleRef.current = true;
      setVisible(true);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        visibleRef.current = false;
        setVisible(false);
      }, idleMs);
    };

    const onPointerDown = (e: Event) => {
      const touch = (e as PointerEvent).pointerType === 'touch';
      const onControl = e.target instanceof Element && e.target.closest(INTERACTIVE) !== null;
      if (tapToHide && touch && !onControl && visibleRef.current) {
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = null;
        visibleRef.current = false;
        setVisible(false);
        return;
      }
      reveal();
    };

    // A touch also fires pointermove on some browsers; only a real mouse
    // move reveals, or a tap that hid the controls would show them again.
    const onPointerMove = (e: Event) => {
      if ((e as PointerEvent).pointerType === 'touch') return;
      reveal();
    };

    reveal();
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', reveal);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', reveal);
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [enabled, idleMs, tapToHide]);

  return visible;
}
