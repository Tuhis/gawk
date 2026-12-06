// Several screens on a phone held upright (R91 CL13, docs/95 D8, §5.5; canvas
// board S3): one screen at a time under the header, tabs to switch under it,
// and the faces below. Pure: the room view feeds it the window's size and
// draws the boxes that come back.

import type { Rect } from '../fitLayout';
import { PHONE_TILE_GAP_PX, TOUCH_TARGET_PX } from './stagePeople';

// The most of the window's height the screen takes.
export const PHONE_SCREEN_MAX_SHARE = 0.4;
// Between the screen, the tabs, the hint and the faces.
export const PHONE_SCREENS_GAP_PX = PHONE_TILE_GAP_PX;
// The hint line under the tabs.
export const PHONE_HINT_PX = 18;

export interface PhoneScreens {
  // The one screen's box: the window's full width.
  screen: Rect;
  // The tabs' top edge, and the faces': both the window's width.
  tabsTop: number;
  facesTop: number;
  // What the faces have down to the call bar.
  facesHeight: number;
}

// `topPx` is the header's band, `bottomPx` what the call bar and the footer
// take off the bottom.
export function phoneScreensLayout(width: number, height: number, aspect: number, topPx: number, bottomPx: number): PhoneScreens | null {
  if (!(width > 0) || !(height > 0) || !(aspect > 0)) return null;
  const h = Math.round(Math.min(width / aspect, height * PHONE_SCREEN_MAX_SHARE));
  const screen: Rect = { x: 0, y: topPx, w: width, h };
  const tabsTop = screen.y + screen.h + PHONE_SCREENS_GAP_PX;
  const facesTop = tabsTop + TOUCH_TARGET_PX + PHONE_HINT_PX + PHONE_SCREENS_GAP_PX;
  return { screen, tabsTop, facesTop, facesHeight: Math.max(0, height - bottomPx - facesTop) };
}

// The screen a sideways swipe goes to: the next one for a swipe to the left,
// the one before for a swipe to the right, stopping at either end.
export function stepScreen(ids: readonly string[], current: string | null, step: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const at = current === null ? 0 : Math.max(0, ids.indexOf(current));
  return ids[Math.max(0, Math.min(ids.length - 1, at + step))];
}
