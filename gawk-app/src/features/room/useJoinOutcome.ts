import { useEffect, useRef, useState } from 'react';
import { isDynamicRoom, useRoomStore, type RoomStatus } from '../../state/roomStore';
import type { RoomFailureKind } from '../../transport/room-session';
import type { RoomGrant } from './grantHandoff';

// How the join went: whether the room has joined once, and whether a
// failed dial was the secret or the pass this tab presented.
export function useJoinOutcome({
  status,
  errorKind,
  grant,
  attachSecret,
  onPassRefused,
}: {
  status: RoomStatus;
  errorKind: RoomFailureKind | null;
  grant: RoomGrant | null;
  attachSecret: string | null;
  onPassRefused: (() => void) | undefined;
}) {
  const joined = status === 'joined';
  // F18 (P3): until the room has joined once there is nothing to control,
  // so a guest's connecting spinner or error card stands alone, without the
  // room's header and footer. A broadcaster in a room keeps them (Stop and
  // their own identity ride on them), and so does a room being minted: it
  // exists, and its creator may pick what to show before its first state.
  const [everJoined, setEverJoined] = useState(false);
  if (joined && !everJoined) setEverJoined(true);

  // The dial we made with a typed secret came back refused. The kind is
  // hedged (no HTTP status reaches JS), but "a secret was just supplied and
  // the join failed" is certain — enough to name the likely cause and to
  // offer another attempt instead of a page reload.
  const secretRefused =
    status === 'error' && attachSecret !== null && (errorKind === 'refused' || errorKind === 'forbidden');
  // R97: the same certainty for a pass — the tab presented one and the
  // first dial failed, so the pass is what was refused.
  const passRefused =
    status === 'error' && !everJoined && grant?.kind === 'pass' && (errorKind === 'refused' || errorKind === 'forbidden');
  const onPassRefusedRef = useRef(onPassRefused);
  onPassRefusedRef.current = onPassRefused;
  useEffect(() => {
    if (passRefused) onPassRefusedRef.current?.();
  }, [passRefused]);

  return { everJoined, secretRefused };
}

// R97 (docs/100 D13): removed by a keeper, on the store's own change. The
// host takes over (its card offers Ask to join); without one, the view
// shows the card itself.
export function useRemovedByKeeper(onRemoved: ((staticRoom: boolean) => void) | undefined): void {
  const onRemovedRef = useRef(onRemoved);
  onRemovedRef.current = onRemoved;
  useEffect(
    () =>
      useRoomStore.subscribe((s, prev) => {
        if (!s.removed || prev.removed) return;
        onRemovedRef.current?.(s.snapshot !== null && !isDynamicRoom(s.snapshot));
      }),
    [],
  );
}
