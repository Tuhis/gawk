import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  ROOM_COMMAND_ATTACH,
  ROOM_DETACH_REASON_CREATOR,
  ROOM_DETACH_REASON_PUBLISHER,
  ROOM_REJECT_NOT_FOUND,
  type RoomAttachment,
} from '../../transport/wire';
import type { RoomRejection, RoomRemoval, RoomStatus } from '../../state/roomStore';
import { rejectionToast, removalToast } from './roomCopy';
import type { ObsShare } from './screen/useObsShare';
import type { RoomScreenShare, SharedScreen } from './screen/useRoomScreenShare';
import type { RoomCommands } from './useRoomSession';

// What the relay says about our own streams, and how each of them leaves
// the room. Every relay state has a visible form: removals and rejections
// are toasts, the rest are cards and pills.
export function useOwnStreamLifecycle({
  status,
  joined,
  attachments,
  commands,
  lastRemoval,
  lastRejection,
  clearRejection,
  share,
  sharedScreen,
  shareStop,
  detachedShareRef,
  obs,
  ownIsObs,
  ownId,
  hostedId,
  showToast,
}: {
  status: RoomStatus;
  joined: boolean;
  attachments: RoomAttachment[];
  commands: RoomCommands;
  lastRemoval: RoomRemoval | null;
  lastRejection: RoomRejection | null;
  clearRejection: () => void;
  share: RoomScreenShare;
  sharedScreen: SharedScreen | null;
  shareStop: () => void;
  detachedShareRef: RefObject<string | null>;
  obs: ObsShare;
  ownIsObs: boolean;
  ownId: string | null;
  hostedId: string | null;
  showToast: (text: string, note?: string) => void;
}) {
  const obsRemoval = obs.onRemoval;
  // Our own stream removed by the creator is a card, not a toast, because
  // it leaves a broadcaster in a room their stream is no longer in.
  const [ownRemoved, setOwnRemoved] = useState(false);
  // Every screen this view has shared, kept past the share's end: the
  // relay's removal of one can arrive after the share has gone (review
  // #926). And each removal is handled once, so a later change of ownId
  // does not replay it as a second toast.
  const sharedIdsRef = useRef<Set<string>>(new Set());
  const desktopRemovalRef = useRef<((broadcastId: string) => boolean) | null>(null);
  const handledRemovalRef = useRef<typeof lastRemoval>(null);
  useEffect(() => {
    if (!lastRemoval || handledRemovalRef.current === lastRemoval) return;
    handledRemovalRef.current = lastRemoval;
    // R97 (docs/100 D21, D22): the desktop app's share, which is ours.
    if (desktopRemovalRef.current?.(lastRemoval.broadcastId)) return;
    // R99 (docs/102 D4): OBS stopped, or this page took it out.
    if (obsRemoval(lastRemoval.broadcastId, lastRemoval.reason)) return;
    if (hostedId !== null && lastRemoval.broadcastId === hostedId && lastRemoval.reason === ROOM_DETACH_REASON_CREATOR) {
      setOwnRemoved(true);
      return;
    }
    // A screen shared from here and taken out of the room: the share ends
    // (it exists only for this room) and the call goes on. Our own Stop
    // sharing needs no toast.
    if (hostedId === null && sharedIdsRef.current.has(lastRemoval.broadcastId)) {
      if (lastRemoval.broadcastId === ownId) {
        detachedShareRef.current = ownId;
        shareStop();
      }
      if (lastRemoval.reason === ROOM_DETACH_REASON_PUBLISHER) return;
    }
    showToast(removalToast(lastRemoval.label, lastRemoval.reason));
  }, [lastRemoval, ownId, hostedId, shareStop, showToast, obsRemoval]);
  // Stop sharing: out of the room at once, then the broadcast ends. A share
  // that ends any other way (the browser's own "Stop sharing", a failure)
  // is taken out when it does.
  const sharedId = sharedScreen?.broadcastId ?? null;
  const stopSharing = useCallback(() => {
    if (sharedId !== null && joined && attachments.some((a) => a.broadcastId === sharedId)) {
      detachedShareRef.current = sharedId;
      commands.detach(sharedId);
    }
    shareStop();
  }, [sharedId, joined, attachments, commands, shareStop]);
  const lastSharedRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = lastSharedRef.current;
    lastSharedRef.current = sharedId;
    if (sharedId !== null) sharedIdsRef.current.add(sharedId);
    if (prev === null || sharedId !== null || prev === detachedShareRef.current) return;
    if (joined && attachments.some((a) => a.broadcastId === prev)) commands.detach(prev);
  }, [sharedId, joined, attachments, commands]);
  const desktopRejectRef = useRef<((command: number) => boolean) | null>(null);
  const obsAttachRejected = obs.onAttachRejected;
  // The room is over for us: a screen shared into it goes with it.
  const sharePhase = share.phase;
  useEffect(() => {
    if (sharePhase !== 'idle' && (status === 'ended' || status === 'error')) shareStop();
  }, [sharePhase, status, shareStop]);
  // R99: an ended room keeps no OBS stream armed for a later visit.
  const obsDisarm = obs.disarm;
  useEffect(() => {
    if (status === 'ended') obsDisarm();
  }, [status, obsDisarm]);
  useEffect(() => {
    if (!lastRejection) return;
    // R99 (docs/102 D5): the gateway said live a moment before the relay
    // knew the broadcast; the Attach goes again in a second.
    if (lastRejection.command === ROOM_COMMAND_ATTACH && ownIsObs && obsAttachRejected(lastRejection.reason)) {
      clearRejection();
      return;
    }
    // A screen shared from here exists only for this room: one the room won't
    // carry must not go on by itself. NotFound is not that: after a relay
    // restart the room session can be back before the stream's own, whose
    // resume attaches it again.
    if (
      lastRejection.command === ROOM_COMMAND_ATTACH &&
      lastRejection.reason !== ROOM_REJECT_NOT_FOUND &&
      sharedId !== null &&
      !attachments.some((a) => a.broadcastId === sharedId)
    ) {
      detachedShareRef.current = sharedId;
      shareStop();
    }
    showToast(rejectionToast(lastRejection.command, lastRejection.reason, lastRejection.message));
    clearRejection();
  }, [lastRejection, clearRejection, showToast, ownIsObs, obsAttachRejected, sharedId, attachments, shareStop, detachedShareRef]);

  return { ownRemoved, sharedId, stopSharing, desktopRemovalRef, desktopRejectRef };
}
