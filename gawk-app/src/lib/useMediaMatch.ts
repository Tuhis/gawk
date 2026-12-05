import { useEffect, useState } from 'react';

// The app's narrow-window breakpoint. Below it the room grid degrades to
// focus and its panel becomes a bottom sheet (room.module.css), and the
// volume controls collapse into a popover (ui/VolumeControl).
export const NARROW_QUERY = '(max-width: 719px)';

// A phone on its side: wide enough for the desktop layout, but a touch screen
// a few hundred pixels tall. Its controls take the phone's compact forms (no
// inline sliders, the quality preset in ⋮); its panels keep the wide layout.
// CSS spells the same pair as `(max-width: 719px), (pointer: coarse) and
// (max-height: 500px)`.
export const LANDSCAPE_PHONE_QUERY = '(pointer: coarse) and (max-height: 500px)';

// A phone held upright: where a room starts in Fit (mobile review F5).
export const PORTRAIT_PHONE_QUERY = '(max-width: 719px) and (orientation: portrait)';

export function useMediaMatch(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia(query).matches;
  });
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [query]);
  return matches;
}

// The controls' phone forms: a narrow window, or a phone in landscape.
export function useCompact(): boolean {
  const narrow = useMediaMatch(NARROW_QUERY);
  const landscapePhone = useMediaMatch(LANDSCAPE_PHONE_QUERY);
  return narrow || landscapePhone;
}
