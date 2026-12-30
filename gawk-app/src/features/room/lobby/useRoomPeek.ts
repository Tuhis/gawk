// The React glue for a peek (transport/room-peek.ts): one session per mount
// and code, dialed on mount and never on a re-render, its answers as state.
// The callbacks are read through a ref, so a caller that acts on an answer
// (the lobby gate entering the room) acts on the session's own event, not on
// a render (CODE-REVIEW's effect rule).

import { useEffect, useRef, useState } from 'react';
import { RoomPeekSession } from '../../../transport/room-peek';
import { ROOM_CAP_CAMERA, ROOM_CAP_VOICE, type RoomPeek } from '../../../transport/wire';
import { selectCertHashList, useTransportStore } from '../../../state/transportStore';

export type PeekView =
  // No answer yet.
  | { status: 'looking' }
  // The room, as of the last record.
  | { status: 'live'; peek: RoomPeek }
  // The room ended while it was being looked at.
  | { status: 'ended' }
  // No peek to be had: an older relay, an unknown code, a refusal, a loss.
  | { status: 'unavailable' };

export interface PeekEvents {
  onPeek?: (peek: RoomPeek) => void;
  onEnded?: () => void;
  onUnavailable?: () => void;
}

// A browser without WebTransport cannot peek (nor join, but that is the
// room view's to say).
export function peekSupported(): boolean {
  return typeof WebTransport !== 'undefined';
}

// A room with cameras is a call (docs/95 D1): what the lobby is for.
export function isCall(peek: RoomPeek): boolean {
  return (peek.caps & ROOM_CAP_CAMERA) !== 0;
}

// R97 (docs/100 D14): the room asks before people join.
export function peekAsks(peek: RoomPeek): boolean {
  return peek.asks === true;
}

export function lobbyHasVoice(peek: RoomPeek): boolean {
  return (peek.caps & ROOM_CAP_VOICE) !== 0;
}

const LOOKING: PeekView = { status: 'looking' };
const UNAVAILABLE: PeekView = { status: 'unavailable' };

// `code` null means "do not look" (the view is 'unavailable').
// `ask`: peek with `?ask=1` (R97, docs/100 D14), so an Ask to join room says
// so. The lobby asks; the after-call screen needs only the count.
export function useRoomPeek(code: string | null, events: PeekEvents = {}, ask = false): PeekView {
  const serverUrl = useTransportStore((s) => s.serverUrl);
  const certHashHex = useTransportStore(selectCertHashList);
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const can = code !== null && peekSupported();
  const [view, setView] = useState<PeekView>(can ? LOOKING : UNAVAILABLE);

  useEffect(() => {
    if (code === null || !peekSupported()) {
      setView(UNAVAILABLE);
      return;
    }
    setView(LOOKING);
    let session: RoomPeekSession | null = null;
    let active = true;
    // A macrotask later, as the room session dials: StrictMode's mount,
    // cleanup, mount must not reach the relay twice.
    const dial = setTimeout(() => {
      session = new RoomPeekSession(
        ask ? { serverUrl, certHashHex, code, ask: true } : { serverUrl, certHashHex, code },
        {
          onPeek: (peek) => {
            if (!active) return;
            setView({ status: 'live', peek });
            eventsRef.current.onPeek?.(peek);
          },
          onEnded: () => {
            if (!active) return;
            setView({ status: 'ended' });
            eventsRef.current.onEnded?.();
          },
          onUnavailable: () => {
            if (!active) return;
            setView(UNAVAILABLE);
            eventsRef.current.onUnavailable?.();
          },
        },
      );
      session.start();
    }, 0);
    return () => {
      active = false;
      clearTimeout(dial);
      session?.stop();
    };
  }, [code, serverUrl, certHashHex, ask]);

  return view;
}
