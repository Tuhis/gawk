import { useMediaMatch } from './useMediaMatch';

// A touch screen with no hover: a phone or tablet, not a laptop whose
// trackpad happens to report touch. Keyboard-only hints, hotkey labels and
// mouse-only controls key off this.
export const TOUCH_QUERY = '(hover: none) and (pointer: coarse)';

export function useTouch(): boolean {
  return useMediaMatch(TOUCH_QUERY);
}

export function isTouchDevice(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(TOUCH_QUERY).matches;
}
