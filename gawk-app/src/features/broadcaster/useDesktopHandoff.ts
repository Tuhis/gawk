import { useCallback, useEffect, useRef, useState } from 'react';
import { useTransportStore } from '../../state/transportStore';
import { nonDefaultRelayOrigin, relayQuerySuffix } from '../../lib/shareLink';
import {
  buildDesktopBroadcastLink,
  claimAutomaticHandoff,
  desktopHandoffOffered,
  launchDesktopLink,
  loadHandoffAuto,
  saveHandoffAuto,
} from '../../lib/desktopLink';
import { stashRoomRejoin, type RoomReturn } from '../room/roomReturn';
import { sanitizeNickname } from '../room/roomPrefs';
import type { HandoffModalKind } from './DesktopHandoffModal';
import type { PendingRoom } from './useBroadcastRoom';

// R67 (docs/69): the desktop app as the other way to broadcast this. The
// offer sits under Start on desktop OSes; a launch opens a modal over the
// card and never touches the browser path underneath (G7, D6).
export function useDesktopHandoff({
  roomReturn,
  linkDesktop,
  pendingRoom,
  roomLabel,
}: {
  roomReturn: RoomReturn | null;
  linkDesktop: boolean;
  pendingRoom: PendingRoom | null;
  roomLabel: string;
}) {
  const [handoffOffered] = useState(desktopHandoffOffered);
  const [handoffAuto, setHandoffAuto] = useState(loadHandoffAuto);
  // What the mount does (D5, D9), decided once and without side effects:
  // the room view may already have launched the app on the way here; a
  // `?desktop=1` link asks for it; a `?room=` link from outside launches it
  // when "always" is set. Never with a dropped or refused `relay=` — the
  // user should see that note in the browser.
  const [handoffStart] = useState<{ modal: HandoffModalKind | null; launch: 'link' | 'auto' | null }>(() => {
    const none = { modal: null, launch: null };
    if (!handoffOffered) return none;
    if (roomReturn?.handoff === 'opening') return { modal: 'opening', launch: null };
    if (roomReturn?.handoff === 'auto') return { modal: 'opened', launch: null };
    if (useTransportStore.getState().relayLinkNote !== null) return none;
    if (linkDesktop) return { modal: 'opening', launch: 'link' };
    if (roomReturn?.source === 'link' && loadHandoffAuto()) return { modal: null, launch: 'auto' };
    return none;
  });
  const [handoffModal, setHandoffModal] = useState<HandoffModalKind | null>(handoffStart.modal);

  // The `gawk://broadcast` link for what this card would start: the pending
  // room, the name in the field, and the relay when it isn't the default
  // (docs/69 D3). Rebuilt on every render, so it follows the room chip, the
  // name and the server picker (the screen subscribes to the server URL).
  const handoffHref = buildDesktopBroadcastLink({
    room: pendingRoom?.code ?? null,
    nick: sanitizeNickname(roomLabel) || null,
    relay: nonDefaultRelayOrigin(),
  });
  // The mount's launch, once. The ref keeps StrictMode's second effect run
  // from launching again; the per-room claim keeps a second link for the
  // same room in this tab from doing so (D5).
  const handoffLaunchedRef = useRef(false);
  useEffect(() => {
    if (handoffLaunchedRef.current || handoffStart.launch === null) return;
    handoffLaunchedRef.current = true;
    if (handoffStart.launch === 'link') {
      launchDesktopLink(handoffHref);
      return;
    }
    if (roomReturn && claimAutomaticHandoff(roomReturn.code)) {
      launchDesktopLink(handoffHref);
      setHandoffModal('opened');
    }
  }, [handoffStart, roomReturn, handoffHref]);
  const setAutoHandoff = useCallback((on: boolean) => {
    saveHandoffAuto(on);
    setHandoffAuto(on);
  }, []);

  // The browser instead of the app. A person who came from a room goes back
  // to it: a stream for a room starts there, after the room's secret where it
  // wants one (docs/44 §4.8), never from this card, which would go live
  // first and learn of the secret after.
  const closeHandoffModal = useCallback(() => {
    if (roomReturn?.source === 'room' && roomReturn.handoff !== undefined) {
      if (roomReturn.nickname !== undefined) stashRoomRejoin(roomReturn.code, roomReturn.nickname);
      // They just chose the browser: "always" must not launch the app again
      // from the room's own button.
      claimAutomaticHandoff(roomReturn.code);
      window.location.hash = `#/room/${roomReturn.code}${relayQuerySuffix()}`;
      return;
    }
    setHandoffModal(null);
  }, [roomReturn]);

  return { closeHandoffModal, handoffOffered, handoffAuto, setAutoHandoff, handoffModal, setHandoffModal, handoffHref };
}
