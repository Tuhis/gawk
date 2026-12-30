import type { RefObject } from 'react';
import { useAutoHide } from '../../lib/useAutoHide';
import { useFullscreen } from '../../lib/useFullscreen';
import { useHotkey } from '../../lib/useHotkey';
import { useStageGestures } from '../../lib/stageGestures';
import { useWakeLock } from '../../lib/useWakeLock';

// The viewer's idle period (ViewerScreen CONTROL_IDLE_MS): the dock fades
// after the same 3 s.
const CONTROL_IDLE_MS = 3000;

// Fullscreen, the screen kept awake, and the overlays' fade.
export function useRoomChrome({
  rootRef,
  stageAspect,
  tilesShown,
  previewOnly,
  overlayOpen,
  touch,
}: {
  rootRef: RefObject<HTMLDivElement | null>;
  // The one picture on the stage's shape, or null: it decides a phone's
  // fullscreen orientation.
  stageAspect: number | null;
  tilesShown: boolean;
  previewOnly: boolean;
  // Anything open over the stage holds the chrome up.
  overlayOpen: boolean;
  touch: boolean;
}) {
  const { isFullscreen, tier, toggle: toggleFullscreen } = useFullscreen(rootRef, null, {
    orientation: () => (stageAspect === null ? null : stageAspect >= 1 ? 'landscape' : 'portrait'),
  });
  useHotkey({ key: 'f' }, () => toggleFullscreen());
  useWakeLock(tilesShown || previewOnly);

  const stageLive = tilesShown || previewOnly;
  const chromeVisible = useAutoHide(CONTROL_IDLE_MS, stageLive && !overlayOpen, { tapToHide: touch });
  // Mobile review F2: a double tap on the stage toggles fullscreen.
  const stageTaps = useStageGestures({ onDoubleTap: () => toggleFullscreen(), stageRef: rootRef, zoomable: false });
  const showChrome = chromeVisible || !stageLive || overlayOpen;

  return { isFullscreen, tier, toggleFullscreen, stageTaps, showChrome };
}
