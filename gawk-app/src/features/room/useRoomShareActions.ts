import { useCallback, useState, type MouseEvent, type RefObject } from 'react';
import type { RoomAttachment } from '../../transport/wire';
import { useTransportStore } from '../../state/transportStore';
import { nonDefaultRelayOrigin } from '../../lib/shareLink';
import {
  buildDesktopBroadcastLink,
  claimAutomaticHandoff,
  desktopHandoffOffered,
  launchDesktopLink,
  loadHandoffAuto,
} from '../../lib/desktopLink';
import { OBS_NO_KEY_BODY, OBS_NO_KEY_TITLE, OBS_WAITING_TITLE, obsLeftToast, obsWaitingBody } from './roomCopy';
import { sanitizeNickname } from './roomPrefs';
import { stashRoomReturn } from './roomReturn';
import { useDesktopShare } from './screen/useDesktopShare';
import type { ObsShare } from './screen/useObsShare';
import type { RoomScreenShare, SharedScreen } from './screen/useRoomScreenShare';
import type { RoomCommands } from './useRoomSession';
import type { OwnBroadcast } from './roomViewTypes';

// The ways to start a stream from the room: the broadcaster page (with the
// desktop app offered beside it), a screen shared from here in a call, the
// desktop app sharing as this person, and OBS.
export function useRoomShareActions({
  code,
  guest,
  nickname,
  onStartStreaming,
  startInRoom,
  onWall,
  commandsRef,
  commands,
  capable,
  joined,
  creator,
  attachments,
  hostedOwn,
  own,
  ownId,
  ownIsObs,
  share,
  sharedScreen,
  sharedId,
  hostedId,
  shareStop,
  stopSharing,
  detachedShareRef,
  obs,
  obsStop,
  showToast,
}: {
  code: string;
  guest: boolean;
  nickname: string | null;
  onStartStreaming: (() => void) | undefined;
  // The start as a dialog over the room (useStartStream).
  startInRoom: () => void;
  onWall: boolean;
  commandsRef: RefObject<RoomCommands | null>;
  commands: RoomCommands;
  capable: boolean;
  joined: boolean;
  creator: boolean;
  attachments: RoomAttachment[];
  hostedOwn: OwnBroadcast | null;
  own: OwnBroadcast | null;
  ownId: string | null;
  ownIsObs: boolean;
  share: RoomScreenShare;
  sharedScreen: SharedScreen | null;
  sharedId: string | null;
  hostedId: string | null;
  shareStop: () => void;
  stopSharing: () => void;
  detachedShareRef: RefObject<string | null>;
  obs: ObsShare;
  obsStop: () => void;
  showToast: (text: string, note?: string) => void;
}) {
  // "Start streaming here" stays in the room (docs/44 §4.8, revision
  // 2026-12-30). Only the desktop app's ways and a party wall still hop to the broadcaster
  // page: the app joins the room as its own participant there, and a room
  // view left open beside it would play the app's own stream back.
  //
  // The hop carries the nickname this participant already answered (a guest
  // stays a guest), so the broadcaster page never asks again.
  //
  // R67 (docs/69 D1, D5): on a desktop OS the room also offers the desktop
  // app. "…or in the desktop app" launches it from its click; with "always"
  // set, "Start streaming here" does too, once per room in this tab. Either
  // way the hop then goes on to the broadcaster as before, which shows the
  // matching modal over the card and never launches a second time — so the
  // browser path is still one click away. Never automatic with a dropped or
  // refused `relay=` link.
  const [handoffOffered] = useState(desktopHandoffOffered);
  const desktopLinkWith = (shareHex: string | null) =>
    buildDesktopBroadcastLink({
      room: code,
      nick: guest || nickname === null ? null : sanitizeNickname(nickname) || null,
      relay: nonDefaultRelayOrigin(),
      share: shareHex,
    });
  const desktopHref = () => desktopLinkWith(null);
  const hopToBroadcaster = (handoff?: 'opening' | 'auto') => {
    if (code !== '') {
      const nick = guest ? null : nickname;
      stashRoomReturn({ code, nickname: nick, source: 'room', ...(handoff ? { handoff } : {}) });
    }
    onStartStreaming?.();
  };
  const startStreaming = () => {
    if (
      !capable &&
      handoffOffered &&
      code !== '' &&
      useTransportStore.getState().relayLinkNote === null &&
      loadHandoffAuto() &&
      claimAutomaticHandoff(code)
    ) {
      launchDesktopLink(desktopHref());
      hopToBroadcaster('auto');
      return;
    }
    // A party wall takes what is published on its relay, not an attach: the
    // broadcaster page publishes there, with a remembered Hide.
    if (onWall && !capable) {
      hopToBroadcaster();
      return;
    }
    startInRoom();
  };
  // The click launches through the hidden iframe rather than the anchor's own
  // navigation, because the page navigates to the broadcaster right after;
  // the anchor keeps its href for copying.
  const startInDesktop = (e: MouseEvent) => {
    e.preventDefault();
    launchDesktopLink(desktopHref());
    hopToBroadcaster('opening');
  };
  const desktopAction =
    handoffOffered && code !== '' ? { href: desktopHref(), onClick: startInDesktop } : null;
  // docs/95 D11: from a call, the desktop app is opened and the call goes
  // on. No hop to the broadcaster page (it would unmount this view and end
  // voice and the camera), so no room return is stashed either: the link
  // carries the room and the name.
  // R97 (docs/100 D18): and a one-time share ticket, so the app shares as
  // this person rather than joining as a second one (useDesktopShare).
  const desktop = useDesktopShare({
    commandsRef,
    capable: capable && joined,
    buildLink: desktopLinkWith,
    ownIds: [sharedId, hostedId],
    onMovedToDesktop: () => {
      if (sharedId !== null) detachedShareRef.current = sharedId;
      shareStop();
    },
    showToast,
  });

  // R99 (docs/102 D6, D7): one screen per person. Taking the OBS stream out
  // here: Detach when it is in the room, then disarm. gawk can't stop OBS,
  // so the toast says it is still streaming.
  const obsCode = obs.key?.broadcastId ?? '';
  const takeObsOut = useCallback(() => {
    if (ownIsObs && ownId !== null && joined && attachments.some((a) => a.broadcastId === ownId)) commands.detach(ownId);
    obsStop();
  }, [ownIsObs, ownId, joined, attachments, commands, obsStop]);
  const stopObsSharing = useCallback(() => {
    const wasIn = ownIsObs;
    takeObsOut();
    if (wasIn) showToast(obsLeftToast(capable, obsCode).text, obsLeftToast(capable, obsCode).note);
  }, [ownIsObs, takeObsOut, showToast, capable, obsCode]);
  const obsArmedNow = obs.phase !== 'off';
  const shareFromDesktop = () => {
    if (obsArmedNow) takeObsOut();
    desktop.shareFromDesktop();
  };
  // Share from OBS, in the click: the browser's own share ends first.
  const shareFromObs = () => {
    if (sharedScreen !== null) stopSharing();
    obs.arm();
  };

  // "Start streaming here" needs a page that can start one and nothing of
  // ours already attached — and, in a room without cameras, is not offered
  // to the creator: a tab holding the creator token with no broadcast of its
  // own is a native app's "Open room view" (the web broadcaster's own view
  // has `own`), whose person already streams from the app, and the offer
  // there is a hop to the broadcaster page. A room with cameras is a call
  // (docs/95 D1): its creator is whoever started it, often from this very
  // tab (#/call), and shares a screen from the call bar as anyone does.
  const canStartStreaming = onStartStreaming != null && !own && (!creator || capable);
  // Every "start streaming" shares from here: the room, its voice and its
  // camera go on. In a call the automatic desktop handoff is not offered.
  const shareHere = hostedOwn === null && onStartStreaming != null;
  const sharing = shareHere && share.phase !== 'idle';
  const startHere = () => {
    if (obsArmedNow) takeObsOut();
    startStreaming();
  };
  // R99 (docs/102 §5): where Share from OBS is offered — a server that takes
  // OBS, a desktop, a view that could start a stream and isn't sharing one.
  const obsOffered = obs.offered && canStartStreaming && hostedOwn === null;
  const obsWaitingShown = obs.offered && (obs.phase === 'no-key' || obs.phase === 'waiting' || obs.phase === 'problem');
  const obsStatus = obsWaitingShown
    ? obs.phase === 'no-key'
      ? { problem: false, title: OBS_NO_KEY_TITLE, body: OBS_NO_KEY_BODY }
      : obs.phase === 'problem' && obs.problem
        ? { problem: true, title: obs.problem.cause, body: obs.problem.fix ?? '' }
        : { problem: false, title: OBS_WAITING_TITLE, body: obsWaitingBody(capable) }
    : null;
  const barObs = obsStatus && capable ? { ...obsStatus, pageHref: obs.pageHref, onCancel: obs.disarm } : null;

  return {
    desktop,
    desktopAction,
    obsCode,
    stopObsSharing,
    obsArmedNow,
    shareFromDesktop,
    shareFromObs,
    canStartStreaming,
    sharing,
    startHere,
    obsOffered,
    obsStatus,
    barObs,
  };
}

export type ObsStatus = NonNullable<ReturnType<typeof useRoomShareActions>['obsStatus']>;
