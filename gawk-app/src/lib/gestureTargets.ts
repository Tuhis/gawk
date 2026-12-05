// What a stage gesture leaves alone, and what counts as a tap (mobile review
// F2/F12, review round 1 on #924). One definition for the stage's double tap
// and pinch (stageGestures.ts) and for tap-to-hide (useAutoHide.ts), so the
// two never disagree about what is a control.

// Controls, menus, panels and sliders keep their own taps and drags. A
// role="button" element counts: a room's Focus thumbnail is a div with that
// role.
export const GESTURE_OWNERS =
  'button, a, input, select, textarea, label, [role="button"], [role="tab"], [role="menu"], [role="menuitem"], [role="dialog"], [role="slider"], [role="complementary"]';

export function ownsGesture(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(GESTURE_OWNERS) !== null;
}

// Two taps closer than this in time are a double tap.
export const DOUBLE_TAP_MS = 300;
// A release farther than this from its own press is a drag, not a tap.
export const TAP_SLOP_PX = 10;
// Two taps farther apart than this are not one double tap.
export const DOUBLE_TAP_SLOP_PX = 30;
