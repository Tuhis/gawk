import { useCallback, useRef, useState } from 'react';
import { useEscape } from '../../lib/useEscape';

// The footer's ⋮ menu (also a right-click anywhere, or on a tile), its
// quality menu, and the one tile whose stats panel is open.
export function useRoomMenus(shownIds: Set<string>) {
  // `tile`: the remote tile the menu was opened on, which adds its Stats.
  const [menu, setMenu] = useState<{ x: number; y: number; tile?: string } | null>(null);
  // The one tile whose stats panel is open, by broadcast ID.
  const [statsTile, setStatsTile] = useState<string | null>(null);
  useEscape(statsTile != null, () => setStatsTile(null));
  const openTileMenu = useCallback((tile: string, x: number, y: number) => setMenu({ x, y, tile }), []);
  const closeStats = useCallback(() => setStatsTile(null), []);
  // A detached tile's panel closes for good, so its stats never reappear
  // on their own when the same broadcast is attached again; so does a hidden
  // one's (docs/90 D13). Adjusted during render, like the fit result in
  // useStageGeometry.
  if (statsTile !== null && !shownIds.has(statsTile)) setStatsTile(null);
  const [presetMenu, setPresetMenu] = useState<{ x: number; y: number } | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const presetButtonRef = useRef<HTMLButtonElement | null>(null);

  return {
    menu,
    setMenu,
    statsTile,
    setStatsTile,
    openTileMenu,
    closeStats,
    presetMenu,
    setPresetMenu,
    menuButtonRef,
    presetButtonRef,
  };
}
