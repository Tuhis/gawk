// R99 (docs/102 D3, D7): an OBS stream in a room. Which rooms this tab keeps
// the OBS stream in, and the browser's OBS key as it changes in other tabs.
//
// "Armed" is per room code in session storage, like the share claim
// (screen/shareClaim.ts): a reload of the room's tab keeps it, another tab
// or a new visit does not. It holds no secret: the key stays in
// localStorage (key.ts), the one place it is kept.

import { useEffect, useState } from 'react';
import { loadObsKey, type ObsKey } from './key';

const ARMED_PREFIX = 'gawk:obs-room:';

function armedKey(code: string): string {
  return ARMED_PREFIX + code.toLowerCase();
}

export function readObsArmed(code: string): boolean {
  if (code === '') return false;
  try {
    return sessionStorage.getItem(armedKey(code)) === '1';
  } catch {
    return false;
  }
}

export function writeObsArmed(code: string, armed: boolean): void {
  if (code === '') return;
  try {
    if (armed) sessionStorage.setItem(armedKey(code), '1');
    else sessionStorage.removeItem(armedKey(code));
  } catch {
    // Armed only until this page goes.
  }
}

// The OBS key this browser holds for the server, kept current: the OBS page
// in another tab creates, resets, pastes or forgets it, and a `storage`
// event says so here. Compared by the key itself, so an unrelated write
// re-renders nothing.
export function useObsKey(serverUrl: string, enabled: boolean): ObsKey | null {
  const [key, setKey] = useState<ObsKey | null>(() => (enabled ? loadObsKey(serverUrl) : null));
  useEffect(() => {
    if (!enabled) {
      setKey(null);
      return;
    }
    const sync = () => {
      const next = loadObsKey(serverUrl);
      setKey((prev) => (prev?.key === next?.key ? prev : next));
    };
    sync();
    window.addEventListener('storage', sync);
    window.addEventListener('focus', sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('focus', sync);
    };
  }, [serverUrl, enabled]);
  return key;
}
