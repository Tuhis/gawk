import { useEffect, useRef, useState } from 'react';
import { DOUBLE_TAP_MS, TAP_SLOP_PX, ownsGesture } from './gestureTargets';

// Auto-hiding UI chrome. Returns whether controls should be
// visible: true on mount and after any pointer/key activity, false after
// `idleMs` of inactivity. When `enabled` is false (e.g. an overlay is up, or
// the viewer isn't actively watching) it stays visible and no timer runs.
//
// `tapToHide` (mobile review F12): on a touch screen a single tap on the
// stage toggles the controls, as in YouTube's player, instead of waiting out
// the timer. It is decided on release, once the double-tap window has passed
// with no second tap (review round 1 on #924): a pinch (a second finger), a
// drag past the tap slop, a double tap (the stage's fullscreen) and a tap on
// a control, a menu or a panel never toggle them.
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

    const hide = () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = null;
      visibleRef.current = false;
      setVisible(false);
    };

    // The touch gesture in progress: the primary finger's press, whether a
    // second finger joined, and a single tap waiting out the double-tap
    // window before it toggles.
    let press: { id: number; x: number; y: number; multi: boolean } | null = null;
    let pendingTap: number | null = null;
    const cancelPendingTap = () => {
      if (pendingTap !== null) clearTimeout(pendingTap);
      pendingTap = null;
    };

    const onPointerDown = (e: Event) => {
      const p = e as PointerEvent;
      if (!tapToHide || p.pointerType !== 'touch') {
        reveal();
        return;
      }
      if (!p.isPrimary) {
        if (press) press.multi = true;
        return;
      }
      if (ownsGesture(e.target)) {
        // A tap on a control wants the controls: a stage tap still waiting
        // to toggle (a near miss just before) is dropped (round 2, #924).
        cancelPendingTap();
        press = null;
        reveal();
        return;
      }
      if (pendingTap !== null) {
        // The second tap of a double tap: neither toggles. Any second press
        // inside the window cancels, even one useStageGestures would not
        // count as a double tap (too far away, or released too late); such a
        // pair then does neither, which is intended. Listening on window,
        // a tap on a bar's own background counts as a stage tap too.
        cancelPendingTap();
        press = null;
        return;
      }
      press = { id: p.pointerId, x: p.clientX, y: p.clientY, multi: false };
    };

    const onPointerUp = (e: Event) => {
      const p = e as PointerEvent;
      if (!press || p.pointerId !== press.id) return;
      const tap = !press.multi && Math.hypot(p.clientX - press.x, p.clientY - press.y) <= TAP_SLOP_PX;
      press = null;
      if (!tap) return;
      pendingTap = window.setTimeout(() => {
        pendingTap = null;
        if (visibleRef.current) hide();
        else reveal();
      }, DOUBLE_TAP_MS);
    };

    const onPointerCancel = () => {
      press = null;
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
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', reveal);
    return () => {
      cancelPendingTap();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', reveal);
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [enabled, idleMs, tapToHide]);

  return visible;
}
