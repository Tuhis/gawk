import { useEffect } from 'react';
import { useRoomStore } from '../../state/roomStore';
import { holdLocalRelay } from '../pop/switch';

// A screen that starts a room or a call keeps the tab on its server until the
// room exists: the start presents that server's credentials, and a party's
// local relay must never receive them (docs/76 item 43, §8). From the first
// room state on, the session is a join, which may move.
export function useRoomStartHold(): void {
  useEffect(() => {
    const release = holdLocalRelay();
    const unsubscribe = useRoomStore.subscribe((s) => {
      if (s.status === 'joined' && s.snapshot !== null) release();
    });
    return () => {
      unsubscribe();
      release();
    };
  }, []);
}
