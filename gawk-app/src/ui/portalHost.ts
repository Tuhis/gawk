import { createContext, useCallback, useContext, useState, type MutableRefObject } from 'react';

// Where a floating layer (a ContextMenu) renders: the root of the screen it
// belongs to, else the body.
//
// A screen goes fullscreen on its own root, not the document, and only that
// root's subtree is drawn then (in CSS pseudo-fullscreen the fixed root
// paints over the body instead). A layer portalled to the body would be
// invisible exactly while the screen is fullscreen, so each screen that can
// go fullscreen names its root here. The root must be a full-window box
// with no backdrop-filter, transform or filter, so window coordinates hold
// inside it.
const PortalHostContext = createContext<HTMLElement | null>(null);

export const PortalHost = PortalHostContext.Provider;

export function usePortalHostElement(): HTMLElement | null {
  return useContext(PortalHostContext);
}

// The root as state, for <PortalHost value>, plus a stable callback ref that
// also keeps `ref` (the one the fullscreen hook holds) current.
export function usePortalHost<T extends HTMLElement>(
  ref: MutableRefObject<T | null>,
): [T | null, (el: T | null) => void] {
  const [el, setEl] = useState<T | null>(null);
  const attach = useCallback(
    (node: T | null) => {
      ref.current = node;
      setEl(node);
    },
    [ref],
  );
  return [el, attach];
}
