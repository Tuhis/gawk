import { useCallback, useEffect, useRef, useState } from 'react';
import { buildViewLink, canShareLinks, shareLinkOrCopy } from '../../lib/shareLink';
import { enterStream, probeHomeForOffer, setBroadcasterLive } from '../pop/switch';
import { useFullscreen } from '../../lib/useFullscreen';
import { useHotkey } from '../../lib/useHotkey';
import { useAutoHide } from '../../lib/useAutoHide';
import { useFlash } from '../../lib/useFlash';
import type { BroadcastSessionLike } from '../../transport/broadcaster';
import type { Status } from './usePublishSession';

// The viewer's idle period (ViewerScreen CONTROL_IDLE_MS): the plain live
// stage's bars fade after it (F13).
const LIVE_IDLE_MS = 3000;

// The stream's view link, copied or (on a phone) shared.
export function useStreamLink({ broadcastId, touch }: { broadcastId: string | null; touch: boolean }) {
  const [copied, flashCopied] = useFlash(1800);
  const handleCopy = useCallback(() => {
    if (!broadcastId) return;
    const link = buildViewLink(broadcastId);
    void navigator.clipboard?.writeText(link).then(flashCopied);
  }, [broadcastId, flashCopied]);
  // Mobile review F9: the stream code chip opens the share sheet on a phone.
  const shareable = touch && canShareLinks();
  const shareStream = useCallback(() => {
    if (!broadcastId) return;
    shareLinkOrCopy({ url: buildViewLink(broadcastId), text: `Watch ${broadcastId} on gawk` }, handleCopy);
  }, [broadcastId, handleCopy]);
  return { copied, handleCopy, shareable, shareStream };
}

// R74: the page's part in following a PoP's offer.
export function useBroadcastPop({
  status,
  resolvedServerUrl,
  pipelineRef,
}: {
  status: Status;
  resolvedServerUrl: string;
  pipelineRef: { readonly current: BroadcastSessionLike | null };
}): void {
  // R74 (docs/76 item 43.3): probe the resolved relay's /echo when the
  // screen opens (and after a switch), so home's offer arrives in time to
  // switch before going live and a PoP's wall state is known before the
  // first /publish. Never while a broadcast runs: its publish session says
  // the same.
  useEffect(() => {
    // An opt-out (item 43.6) holds for one broadcast: this screen's stream,
    // ended by setBroadcasterLive(false).
    enterStream('broadcast');
    if (pipelineRef.current) return;
    void probeHomeForOffer();
  }, [resolvedServerUrl]);
  // A live broadcast is never moved to a PoP (item 43.3).
  const broadcastLive = status === 'connecting' || status === 'area' || status === 'broadcasting' || status === 'reconnecting';
  useEffect(() => {
    setBroadcasterLive(broadcastLive);
  }, [broadcastLive]);
  useEffect(() => () => setBroadcasterLive(false), []);
}

// F3/F5 (UX audit): the live stage has what every stage view has — a ⋮
// with the shared skeleton and fullscreen beside the exit. Inside a room
// the room's footer brings both (and owns the F key).
export function useLiveStageChrome({
  onStage,
  inRoom,
  panelsOpen,
  liveWarning,
  touch,
}: {
  onStage: boolean;
  inRoom: boolean;
  // A sheet is open over the stage (settings, room, server picker).
  panelsOpen: boolean;
  liveWarning: boolean;
  touch: boolean;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const { isFullscreen, toggle: toggleFullscreen } = useFullscreen(stageRef);
  useHotkey({ key: 'f' }, () => {
    if (onStage && !inRoom) toggleFullscreen();
  });
  // Leaving the live stage (Stop, an error, a room) leaves its fullscreen:
  // the next screen reuses the same root node, has no fullscreen control
  // and does not own the F key, so fullscreen would outlive the stage
  // (review, #920).
  const onLiveStage = onStage && !inRoom;
  useEffect(() => {
    if (!onLiveStage) return;
    const el = stageRef.current;
    return () => {
      if (el && document.fullscreenElement === el) void document.exitFullscreen?.();
    };
  }, [onLiveStage]);

  // F13 (UX audit): the plain live stage's bars fade after the viewer's
  // idle period, as the viewer's and the room's do. They stay while
  // anything is open over the stage, and while a warning is up: the
  // streamer has to see that their upload or encoder can't keep up. In a
  // room the room's own fade drives them.
  const liveOverlayOpen = !!menu || panelsOpen;
  const liveBarsVisible =
    useAutoHide(LIVE_IDLE_MS, onLiveStage && !liveOverlayOpen && !liveWarning, { tapToHide: touch }) ||
    liveOverlayOpen ||
    liveWarning;

  return { stageRef, menuButtonRef, menu, setMenu, isFullscreen, toggleFullscreen, liveBarsVisible };
}
