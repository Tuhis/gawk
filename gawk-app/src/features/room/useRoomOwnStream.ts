import { useMemo, useRef } from 'react';
import { useTransportStore } from '../../state/transportStore';
import type { RoomState } from '../../transport/wire';
import type { RoomTarget } from '../../transport/room-session';
import { useRoomScreenShare } from './screen/useRoomScreenShare';
import { useObsShare } from './screen/useObsShare';
import type { OwnBroadcast } from './roomViewTypes';

// What this view brings into the room as its own stream, and from where.
//
// Share screen from the room itself (docs/93 D18 as revised 2026-12-05):
// the screen is attached through this view's own room session, so voice
// and the camera go on. `own` is the broadcaster page's broadcast when this
// view is embedded there, else the screen shared from here, if any.
//
// The toasts both sources raise are the room's, defined by the view after
// this hook (the refs it returns).
export function useRoomOwnStream({
  hostedOwn,
  target,
  snapshot,
  obsArmed,
}: {
  hostedOwn: OwnBroadcast | null;
  target: RoomTarget;
  snapshot: RoomState | null;
  obsArmed: boolean;
}) {
  const shareToastRef = useRef<((text: string, note?: string) => void) | null>(null);
  const share = useRoomScreenShare({ onNote: (n) => shareToastRef.current?.(n.text, n.note) });
  const sharedScreen = share.shared;
  const shareStop = share.stop;
  // The shared screen this view has already sent Detach for, so the share's
  // end does not send a second one (the relay would reject it, a toast).
  const detachedShareRef = useRef<string | null>(null);
  // R99 (docs/102): Share from OBS. Never on the broadcaster page's own room
  // view, which brings its own stream. Its toasts are the room's, defined
  // further down (refs).
  const obsServerUrl = useTransportStore((s) => s.serverUrl);
  const obsStoppedRef = useRef<(() => void) | null>(null);
  const obsLeftRef = useRef<(() => void) | null>(null);
  const obs = useObsShare({
    code: snapshot?.code ?? (target.kind === 'join' ? target.code : ''),
    serverUrl: hostedOwn === null ? obsServerUrl : '',
    initiallyArmed: obsArmed,
    onStopped: () => obsStoppedRef.current?.(),
  });
  const obsLive = sharedScreen === null ? obs.live : null;
  const obsStop = obs.stop;
  const obsExpectOut = obs.expectOut;
  const obsDisarmRef = useRef(obs.disarm);
  obsDisarmRef.current = obs.disarm;
  const own = useMemo<OwnBroadcast | null>(
    () =>
      hostedOwn ??
      (sharedScreen
        ? {
            ...sharedScreen,
            controls: null,
            // The panel's Detach: the command is sent (detachOwn); the share
            // has no reason to go on outside the room.
            onDetach: () => {
              detachedShareRef.current = sharedScreen.broadcastId;
              shareStop();
            },
          }
        : obsLive
          ? {
              ...obsLive,
              preview: null,
              controls: null,
              // The panel's Detach: out of the room, and not back on the
              // next go-live. OBS keeps streaming (D6).
              onDetach: () => {
                obsStop();
                obsLeftRef.current?.();
              },
            }
          : null),
    [hostedOwn, sharedScreen, shareStop, obsLive, obsStop],
  );
  // The own stream is the OBS one (its Stop sharing, its refusals).
  const ownIsObs = hostedOwn === null && sharedScreen === null && obsLive !== null;
  // The broadcaster page's stream, which this view does not own: its cards
  // say "Back to my stream", and a reload must not be offered.
  const hostedId = hostedOwn?.broadcastId ?? null;

  return {
    share,
    sharedScreen,
    shareStop,
    detachedShareRef,
    shareToastRef,
    obs,
    obsStop,
    obsExpectOut,
    obsDisarmRef,
    obsStoppedRef,
    obsLeftRef,
    own,
    ownIsObs,
    hostedId,
  };
}
