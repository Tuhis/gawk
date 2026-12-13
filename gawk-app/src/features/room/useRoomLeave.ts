import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { RoomAttachment } from '../../transport/wire';
import type { RoomStatus } from '../../state/roomStore';
import { HOME } from '../../routing';
import { noteLeft } from '../../lib/leftNote';
import { relayQuerySuffix } from '../../lib/shareLink';
import type { RoomCommands } from './useRoomSession';

// How a broadcaster's leave waits for the relay to confirm its Detach
// before closing the session anyway: a silent relay must not keep them in.
export const LEAVE_DETACH_TIMEOUT_MS = 2000;

// Leaving the room, by choice or because it ended at our own request.
export function useRoomLeave({
  onLeave,
  onLeftCall,
  status,
  joined,
  capable,
  code,
  attachments,
  ownId,
  hostedId,
  leaving,
  setLeaving,
  commands,
  ownIsObs,
  obsStop,
  obsExpectOut,
  obsDisarmRef,
}: {
  onLeave: (() => void) | undefined;
  onLeftCall: ((code: string) => void) | undefined;
  status: RoomStatus;
  joined: boolean;
  capable: boolean;
  code: string;
  attachments: RoomAttachment[];
  ownId: string | null;
  hostedId: string | null;
  leaving: boolean;
  setLeaving: (leaving: boolean) => void;
  commands: RoomCommands;
  ownIsObs: boolean;
  obsStop: () => void;
  obsExpectOut: () => void;
  obsDisarmRef: RefObject<() => void>;
}) {
  // Set by leaveRoom when it is a call being left by choice (CL9): the code
  // the after-call screen is for.
  const leftCallRef = useRef<string | null>(null);
  const leave = useCallback(() => {
    if (onLeave) onLeave();
    else if (leftCallRef.current !== null && onLeftCall) onLeftCall(leftCallRef.current);
    else window.location.hash = HOME;
  }, [onLeave, onLeftCall]);
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  // The error and ended cards' way out names where `leave` goes: home for a
  // standalone guest, back to the broadcaster otherwise.
  const exitLabel = hostedId !== null ? 'Back to my stream' : onLeave ? 'Leave' : 'Home';

  // Leaving by choice (the leave button, the menu) with our stream in the
  // room takes it out first. The relay keeps an attachment across a session
  // end on purpose — a reload must not detach (docs/44 §4.4) — so closing the
  // session alone left the stream playing to everyone in the room. The
  // session closes once the relay confirms (our attachment gone from the
  // roster): stopping it straight after the command would drop the command
  // unsent. A relay that never confirms is waited out, not waited on. Not
  // joined (reconnecting), nothing can be sent, so we just go.
  const ownListed = ownId !== null && attachments.some((a) => a.broadcastId === ownId);
  const leaveRoom = useCallback(() => {
    if (leaving) return;
    // A guest lands on the landing page, which offers the way back (mobile
    // review F8). A broadcaster's own room view goes back to its stream.
    // Out of a call the after-call screen is that way back (docs/95 §5.10),
    // so no note is left for the landing page.
    if (!onLeave && onLeftCall && capable && code !== '') leftCallRef.current = code;
    else if (!onLeave && code !== '') noteLeft({ kind: 'room', code, href: `#/room/${encodeURIComponent(code)}${relayQuerySuffix()}` });
    // R97 (docs/100 D22): the desktop app's share goes out with us.
    if (joined && companionIdRef.current !== null) desktopStopRef.current?.();
    if (!joined || !ownListed || ownId === null) {
      // R99 (docs/102 D6): OBS goes with us, and nothing puts it back.
      obsStop();
      leave();
      return;
    }
    // An OBS stream in the room stays this view's own until the relay
    // confirms the Detach (the wait below); it is disarmed as the view goes.
    if (ownIsObs) obsExpectOut();
    setLeaving(true);
    commands.detach(ownId);
  }, [leaving, joined, ownListed, ownId, commands, leave, onLeave, onLeftCall, capable, code, obsStop, ownIsObs, obsExpectOut]);
  // The desktop app's share (useDesktopShare), which the view keeps current.
  const companionIdRef = useRef<string | null>(null);
  const desktopStopRef = useRef<(() => void) | null>(null);
  // Keyed on the confirmation alone: the broadcaster page hands a fresh
  // onLeave on every render, which must not restart the wait (leaveRef).
  useEffect(() => {
    if (!leaving) return;
    const go = () => {
      obsDisarmRef.current();
      leaveRef.current();
    };
    if (!ownListed || !joined) {
      go();
      return;
    }
    const t = setTimeout(go, LEAVE_DETACH_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [leaving, ownListed, joined]);

  // Ending the room ourselves needs no card telling us it ended: once the
  // relay confirms (status 'ended'), we are simply out — a broadcaster back
  // on their own live stage, anyone else home. This flag, not the end
  // reason, says it was us: another creator-token holder ends with the same
  // reason.
  const [endRequested, setEndRequested] = useState(false);
  const endRoom = useCallback(() => {
    setEndRequested(true);
    commands.endRoom();
  }, [commands]);
  // Keyed on the end alone, like the wait above: a fresh onLeave on every
  // render must not leave again (leaveRef).
  useEffect(() => {
    if (status === 'ended' && endRequested) leaveRef.current();
  }, [status, endRequested]);

  return { leave, exitLabel, leaveRoom, companionIdRef, desktopStopRef, endRequested, endRoom };
}
