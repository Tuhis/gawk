import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { PortalHost } from '../../ui/portalHost';
import styles from './room.module.css';
import { Button } from '../../ui/Button';
import { ContextMenu } from '../../ui/ContextMenu';
import { Toast } from '../../ui/Toast';
import { SpeakerIcon } from '../../ui/Icons';
import { NARROW_QUERY, useCompact, useMediaMatch } from '../../lib/useMediaMatch';
import { useTouch } from '../../lib/touch';
import { relayQuerySuffix } from '../../lib/shareLink';
import {
  ROOM_CLIENT_WEB_BROADCASTER,
  ROOM_CLIENT_WEB_VIEWER,
  ROOM_PARTICIPANT_FLAG_STREAMING,
  type RoomAttachment,
} from '../../transport/wire';
import { KnockPrompt } from './ask/KnockPrompt';
import { useAdmission } from './ask/useAdmission';
import { OutcomeCard } from './lobby/KnockFlow';
import { LOBBY_ASK_LABEL, PASS_CHECK_BODY, PASS_CHECK_TITLE, REMOVED_TITLE, RETRY_LABEL, removedBody } from './lobby/lobbyCopy';
import type { RoomTarget } from '../../transport/room-session';
import { bytesToHex } from '../../transport/connection';
import { isDynamicRoom, isRoomCreator, mayAttach, roomHasCameras, roomHasVoice, useRoomStore } from '../../state/roomStore';
import { ServerIndicator } from '../servers/ServerIndicator';
import { NicknamePrompt } from './NicknamePrompt';
import { CallGate } from './lobby/CallGate';
import { CallEnded } from './lobby/CallEnded';
import { peekSupported, useRoomPeek } from './lobby/useRoomPeek';
import { RoomPanel } from './RoomPanel';
import { CreatorBadge } from './CreatorBadge';
import { SHARING_FROM_DESKTOP, SHARING_FROM_OBS, obsLeftToast, obsShareNote, obsStoppedToast, rejectionToast } from './roomCopy';
import { loadNickname } from './roomPrefs';
import { setVisibility, toggleStream } from './roomVisibility';
import { clearGrant, readGrant, stashGrant, stashPass } from './grantHandoff';
import { clearRoomRejoin, readRoomRejoin } from './roomReturn';
import { AttachSecretPrompt } from './AttachSecretPrompt';
import { useRoomSession, type RoomCommands } from './useRoomSession';
import { useRoomVoice } from './voice/useRoomVoice';
import { useCallVoice } from './voice/useCallVoice';
import { LISTENING_LINE, callVoiceNotice } from './voice/voiceCopy';
import { RoomCameraProvider, useRoomCameraHost } from './camera/RoomCamera';
import { CAMERA_TERMS_LEAD } from './camera/cameraCopy';
import { TermsPromptModal } from '../broadcaster/PublishPrompts';
import { VoiceButton, VoiceDock, VoiceInvite, VoiceThumbBar } from './voice/VoicePanel';
import { inVoice } from './voice/voiceStore';
import { loadTalkModeChosen } from './voice/voicePrefs';
import { enterStream, roomStreamKey } from '../pop/switch';
import { CallBar, type BarPopover } from './stage/CallBar';
import { FaceMenu, type FaceSafety } from './stage/FaceMenu';
import { PageDots, PhonePeoplePage, PhoneScreenTabs, PhoneSpeaker } from './stage/PhoneCall';
import { SelfFace } from './stage/SelfFace';
import { StagePeople } from './stage/StagePeople';
import { SELF_SIDE_PX, columnCapacity, faceMenuHasParts, selfFaceSize, type StagePerson } from './stage/stagePeople';
import stageStyles from './stage/stage.module.css';
import { useCallTelemetryGate } from './telemetryConsent';
import { useCallTelemetry } from './useCallTelemetry';
import type { RoomViewProps } from './roomViewTypes';
import { useRoomNickname } from './useRoomNickname';
import { useRoomOwnStream } from './useRoomOwnStream';
import { useAttachSecret } from './useAttachSecret';
import { useRoomMixer, useRoomSound } from './useRoomSound';
import { useOwnAttach } from './useOwnAttach';
import { useJoinOutcome, useRemovedByKeeper } from './useJoinOutcome';
import { useRoomLayout } from './useRoomLayout';
import { useRoomPreset } from './useRoomPreset';
import { useCallLayout } from './useCallLayout';
import { useRoomPanel, useRoomVoiceStatus } from './useRoomPanel';
import { useRoomMenus } from './useRoomMenus';
import { useRoomToast } from './useRoomToast';
import { useOwnStreamLifecycle } from './useOwnStreamLifecycle';
import { useRoomChrome } from './useRoomChrome';
import { useRoomLeave } from './useRoomLeave';
import { useRoomLinks } from './useRoomLinks';
import { useRoomShareActions } from './useRoomShareActions';
import { StartStreamDialog } from './screen/StartStreamDialog';
import { useShareControls } from './screen/ShareControls';
import { useStartStream } from './screen/useStartStream';
import { useOnOwnWall } from '../pop/wall';
import { useInviteAskLine } from './useInviteAskLine';
import { presetMenuItems, roomMenuItems } from './roomMenuItems';
import { useStageGeometry, useVoiceFooterFit } from './useStageGeometry';
import { StageTiles } from './StageTiles';
import type { NativeSurface } from './RoomTile';
import { MERGED_SURFACE, useMergedNative } from './native/useMergedNative';
import { elementFullscreenAvailable } from '../../lib/useFullscreen';
import { ObsStatusPill, RoomCards } from './RoomCards';
import { RoomHeaderBar } from './RoomHeaderBar';
import { RoomFooter } from './RoomFooter';
import { useRoomSafety } from './useRoomSafety';

export { LEAVE_DETACH_TIMEOUT_MS } from './useRoomLeave';
export type { OwnBroadcast, RoomHeaderContext, RoomViewProps } from './roomViewTypes';

const NO_ATTACHMENTS: RoomAttachment[] = [];

// The cinematic dock. Video edge to edge, a header and a footer overlay that
// fade after the viewer's idle period, an optional people-and-chat panel that
// stays until closed. Two choices in the footer: the layout — grid or fit
// (every POV shown, all mixed), focus (one large + the rest small in a glass
// strip, focused audio only) — and what is shown (R86, docs/90): all
// streams, the ones chosen, or none (no media sessions at all; the control
// session stays).
//
// The view is a composition: each concern is a hook beside this file
// (identity, the own stream, the session's satellites, layout, the call's
// stage, sound, chrome, leaving) and the markup's large parts are
// components (StageTiles, RoomCards, RoomHeaderBar, RoomFooter). The hooks
// are called in the order their effects must run.
export function RoomView({
  target,
  grant = null,
  own: hostedOwn = null,
  obsArmed = false,
  onLeave,
  onLeftCall,
  onStartStreaming,
  presetNickname,
  linkNickname,
  header,
  footerActions: hostActions,
  footerExit: hostExit,
  onRemoved,
  onPassRefused,
}: RoomViewProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  // The root as state too: a tile portals its stats panel into it.
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const setRoot = useCallback((el: HTMLDivElement | null) => {
    rootRef.current = el;
    setRootEl(el);
  }, []);
  const status = useRoomStore((s) => s.status);
  const snapshot = useRoomStore((s) => s.snapshot);
  const retryNote = useRoomStore((s) => s.retryNote);
  const endReason = useRoomStore((s) => s.endReason);
  const errorKind = useRoomStore((s) => s.errorKind);
  const lastRejection = useRoomStore((s) => s.lastRejection);
  const lastRemoval = useRoomStore((s) => s.lastRemoval);
  const removed = useRoomStore((s) => s.removed);
  const clearRejection = useRoomStore((s) => s.clearRejection);

  // The room session, for the hooks that act through it. Set right after
  // useRoomSession below; read only in events and effects.
  const commandsRef = useRef<RoomCommands | null>(null);

  const identity = useRoomNickname({ presetNickname, linkNickname, commandsRef });
  const { nickname, guest, ready, editingNick, setEditingNick, submitNickname } = identity;
  // The Creator chip's help (CreatorBadge); open counts as an overlay.
  const [creatorHelpOpen, setCreatorHelpOpen] = useState(false);

  const ownStream = useRoomOwnStream({ hostedOwn, target, snapshot, obsArmed });
  const { share, sharedScreen, shareStop, detachedShareRef, obs, obsStop, own, ownIsObs, hostedId } = ownStream;

  // The room's code: the relay's form once it has one, else the link's.
  const code = snapshot?.code ?? (target.kind === 'join' ? target.code : '');
  const secret = useAttachSecret({
    grant,
    attachOk: mayAttach(snapshot),
    joined: status === 'joined',
    code,
    commandsRef,
  });
  const { attachSecret } = secret;

  const mixerRef = useRoomMixer();

  // R79 room voice: the client lives with the room view, not the panel (the
  // panel unmounts when closed; a call must not).
  const roomVoice = useRoomVoice({ mixerRef, commandsRef });
  // R91 (docs/95 D6, D7): in a room with cameras, joining the room joins
  // voice, listening; the hook acts on the room's first state, nowhere else.
  const callNoticeRef = useRef<((text: string) => void) | null>(null);
  const callVoice = useCallVoice({ actions: roomVoice.actions, onNotice: (text) => callNoticeRef.current?.(text) });
  const voice = { actions: callVoice.actions, events: roomVoice.events };
  // R89 room cameras (docs/93): the camera and the view ticket live with the
  // room view too. The layout reads them through RoomCameraProvider below.
  const camera = useRoomCameraHost({ commandsRef });
  // R93 (docs/97 D4, D8): the room view's telemetry gate, read by every
  // collector it owns, and the call session that reports a call whole.
  const telemetryAllowed = useCallTelemetryGate();
  const streamsShownRef = useRef(0);
  const callTelemetry = useCallTelemetry({
    playoutStats: roomVoice.playoutStats,
    streamsShown: () => streamsShownRef.current,
  });

  // R97 (docs/100 §5.4, §5.11): Ask to join as the people inside see it, and
  // the desktop share's answers. Read through refs by the session.
  const admission = useAdmission({ commandsRef, mixerRef });
  const askRejectRef = useRef<((command: number, reason: number, message: string) => void) | null>(null);
  const shareHandoffRef = useRef<((ticket: Uint8Array, claimKey: Uint8Array) => void) | null>(null);
  const askEvents = useMemo(
    () => ({
      onPass: (pass: Uint8Array) => {
        const c = useRoomStore.getState().snapshot?.code;
        if (c) stashPass(c, bytesToHex(pass));
      },
      onShareHandoff: (ticket: Uint8Array, claimKey: Uint8Array) => shareHandoffRef.current?.(ticket, claimKey),
      onRejected: (command: number, reason: number, message: string) => askRejectRef.current?.(command, reason, message),
    }),
    [],
  );

  const commands = useRoomSession({
    target: ready ? target : null,
    nickname: nickname ?? '',
    clientKind: own ? ROOM_CLIENT_WEB_BROADCASTER : ROOM_CLIENT_WEB_VIEWER,
    grant: secret.effectiveGrant,
    dialNonce: secret.dialNonce,
    voiceEvents: voice.events,
    cameraEvents: camera.events,
    telemetryEvents: callTelemetry.events,
    askEvents,
    onSecretAccepted: secret.onSecretAccepted,
  });
  commandsRef.current = commands;
  // R100 (docs/103): Report and Block, and what blocking hides here.
  const safety = useRoomSafety({ code, snapshot, commands });

  const joined = status === 'joined';
  const { ownId, ownLabel, you, shownNickname, leaving, setLeaving, gatedOut, detachOwn } = useOwnAttach({
    joined,
    snapshot,
    own,
    nickname,
    commands,
  });
  const { everJoined, secretRefused } = useJoinOutcome({ status, errorKind, grant, attachSecret, onPassRefused });
  const chromeReady = everJoined || own != null || target.kind === 'mint';

  // Keyed by the code in lower case, as the grant handoff is.
  const picksKey = code.toLowerCase();
  const attachments: RoomAttachment[] = snapshot?.attachments ?? NO_ATTACHMENTS;
  const layout = useRoomLayout({ picksKey, attachments, blocked: safety.blockedStreams });
  const { visibility, changeVis, visOpen, setVisOpen, mode, setMode, callScreens, setCallScreens } = layout;
  const { numbered, roomIds, shown, shownIds, setFocusedId, focused, focus } = layout;
  const narrow = useMediaMatch(NARROW_QUERY);
  // The controls' phone forms: narrow, or a phone on its side (mobile
  // review F4). `narrow` alone still decides the panel and the call layout.
  const compact = useCompact();
  const touch = useTouch();
  // Mobile review F7: on a touch phone ⋮ is a bottom sheet.
  const menuSheet = touch && compact;
  const { preset, setPreset, mainConfig, smallConfig } = useRoomPreset();
  streamsShownRef.current = shown.length;

  // A control-session reconnect keeps the stage: media sessions are independent of it.
  const tilesShown = (joined || status === 'reconnecting') && shown.length > 0;

  const capable = (joined || status === 'reconnecting') && roomHasCameras(snapshot);
  layout.camerasRef.current = capable;
  const hasVoice = roomHasVoice(snapshot);
  const { voicePhase, voiceListening, voicePrivate, voiceRosterLen, voiceAvailable, micSettingsOffered, micLive } =
    useRoomVoiceStatus(hasVoice);
  // iPhone's merged player is up. It is fed by every tile, and a phone held
  // upright mounts one at a time: turning it keeps the wide layout until it closes.
  const [mergedUp, setMergedUp] = useState(false);
  const callLayout = useCallLayout({
    rootRef,
    capable,
    narrow: narrow && !mergedUp,
    snapshot,
    you,
    roomKey: picksKey,
    attachments,
    shown,
    focused,
    setFocusedId,
    mode,
    callScreens,
    selfMicOff: hasVoice && !micLive,
  });
  const { effectiveMode, call, faceMenu, faceMenuPerson, openFaceMenu, closeFaceMenu, rootSize, bubblePx } = callLayout;
  const { selfPerson, phone, phoneScreens, phoneCall, selfStreamId, shapes } = callLayout;

  // A broadcaster's None is "preview only": their own screen full bleed, no
  // /subscribe to anyone (the bandwidth saver), the control session kept.
  // Same persisted None as a viewer's (docs/90 D2).
  const previewOnly = visibility === 'none' && own?.preview != null && (joined || status === 'reconnecting');
  const sound = useRoomSound({ mixerRef, tilesShown, capable });
  const { needsGesture, soundLive } = sound;

  const panel = useRoomPanel({ hasVoice, capable, joined, voicePhase, voiceAvailable, voiceRosterLen });
  const { panelOpen, setPanelOpen, openVoice, togglePanel, confirmingEnd, setConfirmingEnd } = panel;
  // The right-hand column (or the phone sheet) is taken: the stage and the
  // overlays give it room.
  const sideOpen = panelOpen;
  // The call bar (docs/95 D10): what is open from it, and whether anything
  // of it holds the chrome up (CallBar's onBusyChange).
  const [barPopover, setBarPopover] = useState<BarPopover | null>(null);
  const [barBusy, setBarBusy] = useState(false);
  // The stack above the bar, as the bar measured it (null: none).
  const [aboveBox, setAboveBox] = useState<{ width: number; height: number } | null>(null);
  const onAboveBox = useCallback((box: { width: number; height: number } | null) => {
    setAboveBox((prev) =>
      prev === box || (prev !== null && box !== null && prev.width === box.width && prev.height === box.height) ? prev : box,
    );
  }, []);

  const menus = useRoomMenus(shownIds);
  const { menu, setMenu, statsTile, setStatsTile, presetMenu, setPresetMenu, menuButtonRef, presetButtonRef } = menus;

  const { toast, showToast, clearToast, linkCopied, flashLinkCopied } = useRoomToast();

  const lifecycle = useOwnStreamLifecycle({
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
  });
  const { ownRemoved, sharedId, stopSharing } = lifecycle;
  ownStream.shareToastRef.current = showToast;
  callNoticeRef.current = showToast;
  // R97: the six admission and desktop-share commands' refusals. Gone is
  // quiet (someone answered first); a ShareHandoff refusal opens the desktop
  // app without a ticket; the rest are the room's toast.
  askRejectRef.current = (command, reason, message) => {
    if (admission.onRejected(command, reason)) return;
    if (lifecycle.desktopRejectRef.current?.(command)) return;
    showToast(rejectionToast(command, reason, message));
  };

  // The one picture on the stage decides a phone's fullscreen orientation
  // (review round 1 on #924): Focus's stream, or a lone stream; a stage of
  // several keeps the phone as it is held.
  const stagePicture = effectiveMode === 'focus' ? focused : shown.length === 1 ? shown[0].attachment : null;
  const stageAspect = stagePicture ? (shapes[stagePicture.broadcastId] ?? null) : null;
  // iPhone: that one picture's hidden video, for native fullscreen. A tile
  // clears only its own, since the next one may have reported first.
  const [native, setNative] = useState<{ id: string; surface: NativeSurface } | null>(null);
  const onNativeSurface = useCallback((id: string, surface: NativeSurface | null) => {
    setNative((prev) => (surface ? { id, surface } : prev?.id === id ? null : prev));
  }, []);
  // The creator guard keeps a help left open by a creator who lost the
  // flag (a reconnect without the token) from pinning the chrome forever.
  const anyOverlayOpen =
    !!menu ||
    !!presetMenu ||
    !!faceMenuPerson ||
    visOpen ||
    sound.masterOpen ||
    editingNick ||
    // docs/95 OD7: the call bar fades with the chrome, so what is open from
    // it or drawn above it (a popover, the share menu, a toast, a note, the
    // listening line) holds the chrome as any open overlay does.
    (capable && barBusy) ||
    (creatorHelpOpen && isRoomCreator(snapshot));
  const { isFullscreen, tier, toggleFullscreen, stageTaps, showChrome } = useRoomChrome({
    rootRef,
    stageAspect,
    tilesShown,
    previewOnly,
    overlayOpen: anyOverlayOpen,
    touch,
    // A call's people page shows no stream, so fullscreen stays the room's.
    nativeSurface: phoneCall.page === 'people' ? null : (native?.surface ?? null),
    deliveryMode: mainConfig.delivery,
  });
  // While the native player is up what it shows stays the target: a stream
  // joining or leaving the room must not close it.
  const held = tier === 'video' && native ? native.id : null;
  const nativeTarget = held ?? stagePicture?.broadcastId ?? null;
  // Several streams side by side: one picture merged from all of them.
  const [gated] = useState(() => !elementFullscreenAvailable());
  const [previewVideo, setPreviewVideo] = useState<HTMLVideoElement | null>(null);
  const merged = useMergedNative({
    wanted:
      gated &&
      tilesShown &&
      (held
        ? held === MERGED_SURFACE
        : effectiveMode !== 'focus' && phoneCall.page !== 'people' && shown.length > 1),
    sources: shown.map(({ attachment: a }) => ({
      id: a.broadcastId,
      label: `${a.label || a.broadcastId}${a.live ? '' : ' · away'}`,
      video: own?.preview && a.broadcastId === own.broadcastId ? previewVideo : null,
    })),
    active: mergedUp,
    setActive: setMergedUp,
    mixerRef,
    onSurface: onNativeSurface,
  });

  const roomKey = snapshot && snapshot.key.length > 0 ? bytesToHex(snapshot.key) : null;

  const { leave, exitLabel, leaveRoom, companionIdRef, desktopStopRef, endRequested, endRoom } = useRoomLeave({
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
    obsExpectOut: ownStream.obsExpectOut,
    obsDisarmRef: ownStream.obsDisarmRef,
  });

  const { copyLink, canShare, shareLink, copyCode } = useRoomLinks({ code, showToast, flashLinkCopied });
  const shareable = touch && canShare;

  const creator = isRoomCreator(snapshot);
  const dynamic = isDynamicRoom(snapshot);
  // Said by the button, so the question isn't a surprise.
  const onWall = useOnOwnWall(code);
  const startNeedsSecret = snapshot !== null && !mayAttach(snapshot) && !onWall;
  const startStream = useStartStream({
    code,
    status,
    attachOk: mayAttach(snapshot),
    capable,
    onWall,
    startShare: share.start,
    presentSecret: secret.presentSecret,
    dialWithSecret: secret.dialWithSecret,
    forgetDialedSecret: secret.forgetDialedSecret,
    clearToast,
  });
  const shareControls = useShareControls({ share, capable, stopSharing });
  const footerActions = hostActions ?? shareControls?.footerActions;
  const footerExit = hostExit ?? shareControls?.footerExit;
  const shareActions = useRoomShareActions({
    code,
    guest,
    nickname,
    onStartStreaming,
    startInRoom: startStream.begin,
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
  });
  const { desktop, desktopAction, obsArmedNow, canStartStreaming, sharing, startHere, obsOffered, obsStatus } = shareActions;
  // The refs the session, the leave and the lifecycle read the desktop
  // app's share and OBS through, now that both exist.
  shareHandoffRef.current = desktop.onShareHandoff;
  companionIdRef.current = desktop.companionId;
  desktopStopRef.current = desktop.stopCompanion;
  lifecycle.desktopRejectRef.current = desktop.onRejected;
  lifecycle.desktopRemovalRef.current = desktop.onRemoval;
  const companionId = desktop.companionId;
  ownStream.obsStoppedRef.current = () => showToast(obsStoppedToast(capable));
  ownStream.obsLeftRef.current = () =>
    showToast(obsLeftToast(capable, shareActions.obsCode).text, obsLeftToast(capable, shareActions.obsCode).note);

  useRemovedByKeeper(onRemoved);
  const inviteAskLine = useInviteAskLine({ admission, target, snapshot });
  // The People button's count of who waits (D16).
  const waitingCount = capable ? admission.knocks.length : 0;
  // R91 (docs/95 §5.4): nobody else is in this call, in the room or in its
  // voice channel.
  const aloneInCall =
    capable && snapshot !== null && snapshot.participants.every((p) => p.id === snapshot.yourId) && call.people.every((p) => p.you);
  const creatorBadge = creator ? <CreatorBadge open={creatorHelpOpen} onOpenChange={setCreatorHelpOpen} /> : null;
  // The header's two totals: broadcasts on the stage, and the people in the
  // room who are not streaming. Per-POV viewer counts stay in the panel.
  const streaming = attachments.length;
  const watching =
    snapshot?.participants.filter((p) => (p.flags & ROOM_PARTICIPANT_FLAG_STREAMING) === 0).length ?? 0;

  const inCall = capable && snapshot !== null ? snapshot.participants.length : null;

  // ⋮'s Quality… (phones): the preset menu where ⋮ was, anchored to it.
  const openPresetFromMenu = () => {
    const r = menuButtonRef.current?.getBoundingClientRect();
    if (r) setPresetMenu({ x: r.right, y: r.top - 6 });
  };
  // F5 (UX audit): stats are reached the same way on every stage view, a
  // button before ⋮ and Stats in ⋮. Here they open the focused stream's in
  // focus, the first one's in grid and fit (a focus left over from before
  // is invisible there, review #920); a tile's right-click picks any tile.
  // A broadcaster's own view brings its own stats button (footerActions).
  const statsStream = effectiveMode === 'focus' ? focused : (shown[0]?.attachment ?? null);
  const statsTarget = !footerActions && tilesShown ? (statsStream?.broadcastId ?? null) : null;
  const toggleStats = () => setStatsTile((t) => (t !== null ? null : statsTarget));
  const menuItems = roomMenuItems({
    menuTile: menu?.tile,
    statsTarget,
    statsTile,
    toggleStats,
    setStatsTile,
    compact,
    preset,
    openPresetFromMenu,
    copyLink,
    dynamic,
    copyCode,
    editName: () => setEditingNick(true),
    isFullscreen,
    toggleFullscreen,
    creator,
    confirmEnd: () => {
      setPanelOpen(true);
      setConfirmingEnd(true);
    },
    capable,
    narrow,
    micSettingsOffered,
    setBarPopover,
    menuSheet,
    leaveRoom,
    tileSafety: (() => {
      const a = menu?.tile ? attachments.find((x) => x.broadcastId === menu.tile) : undefined;
      if (!a || a.broadcastId === ownId || a.broadcastId === own?.broadcastId) return null;
      return {
        onReport: safety.reports ? () => safety.reportStream(a) : null,
        onBlock: () => safety.blockStream(a),
      };
    })(),
  });

  // R100 (docs/103 §5.4, §5.6): Report and Block on someone else's face.
  // A native Mumble user is reported by name; a blocked face has no menu
  // but Unblock lives in People.
  const faceSafety = (person: StagePerson): FaceSafety | null => {
    if (person.you || snapshot === null) return null;
    if (person.participantId !== null) {
      const p = snapshot.participants.find((x) => x.id === person.participantId);
      if (!p || safety.blocks.person(p.id)) return null;
      return {
        onReport: safety.reports ? () => safety.reportPerson(p) : null,
        onBlock: () => safety.blockPerson(p),
      };
    }
    const row = person.voice;
    if (!row) return null;
    const u = { session: row.session, name: row.mumbleName };
    return {
      onReport: safety.reports ? () => safety.reportVoiceUser(u) : null,
      onBlock: () => safety.blockVoiceUser(u),
    };
  };
  const hasFaceMenu = (person: StagePerson) => faceMenuHasParts(call.menuParts(person)) || faceSafety(person) !== null;

  const geometry = useStageGeometry({
    stageRef: callLayout.stageRef,
    effectiveMode,
    tilesShown,
    capable,
    narrow,
    phone,
    shown,
    shapes,
    aboveBox,
    call,
    facesBeside: callLayout.facesBeside,
    bubblePx,
    selfPerson,
    selfStreamId,
    focused,
  });
  const { cols, screensSwitch, barLifted, bottomBandPx, selfLiftPx, selfBottomPx } = geometry;
  const voiceSlotShown = chromeReady && !narrow && !capable && hasVoice && snapshot != null;
  const { footerRef, footerLeftRef, footerRightRef, footerVoiceRef, voiceFit } = useVoiceFooterFit(voiceSlotShown);

  // The two ways back from an empty stage the viewer chose (D10).
  const chooseOpen = () => {
    changeVis((s) => setVisibility(s, 'some', roomIds));
    setMenu(null);
    setPresetMenu(null);
    setVisOpen(true);
  };

  // P4 (docs/82): a voice-only room's voice is part of the room, not a bar
  // over it. Not in voice and someone is: the invite chip; in voice: the
  // dock. Both sit in the footer row on a wider screen (a room with cameras
  // has the call bar instead, docs/93 OD16).
  const voiceInvite =
    !capable && hasVoice && snapshot && joined && !panel.inviteHidden && !panelOpen && !inVoice(voicePhase) ? (
      <VoiceInvite
        snapshot={snapshot}
        actions={voice.actions}
        place={narrow ? 'stage' : 'footer'}
        onHide={() => panel.setInviteHidden(true)}
        // A first join asks how to talk, in the panel.
        onJoin={(listenOnly) => {
          if (!listenOnly && !loadTalkModeChosen()) openVoice();
        }}
      />
    ) : null;
  const voiceSlot =
    !narrow && !capable && hasVoice && snapshot ? (
      <div
        ref={footerVoiceRef}
        className={styles.footerVoice}
        data-stacked={voiceFit === 'stacked' ? 'true' : undefined}
        data-testid="room-footer-voice"
      >
        {(joined || status === 'reconnecting') && (
          <VoiceDock snapshot={snapshot} actions={voice.actions} onOpenPanel={openVoice} />
        )}
        {voiceInvite && <span className={styles.footerFade}>{voiceInvite}</span>}
      </div>
    ) : null;

  // Not in a room with cameras (docs/95 D15): its panel has no voice
  // section for the button to open.
  const voiceButton =
    hasVoice && snapshot && !capable ? (
      <VoiceButton
        snapshot={snapshot}
        open={panelOpen}
        onToggle={togglePanel}
        hint={panel.showVoiceHint}
        onHintDone={panel.dismissVoiceHint}
      />
    ) : null;

  const aboveBarCls = capable ? stageStyles.aboveBar : undefined;
  const unmutePrompt =
    needsGesture && soundLive ? (
      <button className={[styles.unmutePrompt, aboveBarCls].filter(Boolean).join(' ')} onClick={sound.resumeSound}>
        <SpeakerIcon /> Tap for sound
      </button>
    ) : null;
  // R91 (docs/95 §5.4): while listening in a call, until Unmute has worked
  // once on this device: what listening means, and who would hear (the
  // Mumble notice must be readable BEFORE the first word in a shared
  // channel). Not while a refused microphone has its own line there.
  const listeningLine =
    capable && hasVoice && voiceListening && !callVoice.unmutedOnce ? (
      <Toast className={[styles.toastWithNote, aboveBarCls].filter(Boolean).join(' ')}>
        {LISTENING_LINE}
        <span className={styles.toastNote}>{callVoiceNotice(voicePrivate)}</span>
      </Toast>
    ) : null;
  const toastEl = toast ? (
    <Toast className={[toast.note ? styles.toastWithNote : undefined, aboveBarCls].filter(Boolean).join(' ') || undefined}>
      {toast.text}
      {toast.note && <span className={styles.toastNote}>{toast.note}</span>}
    </Toast>
  ) : null;

  return (
    <RoomCameraProvider host={camera.host} facesOff={visibility === 'none'}>
    <PortalHost value={rootEl}>
    <div
      ref={setRoot}
      className={[styles.root, isFullscreen && tier === 'pseudo' ? styles.pseudoFullscreen : ''].join(' ')}
      data-mode={effectiveMode}
      data-status={status}
      data-side={sideOpen ? (panelOpen ? 'people' : 'voice') : undefined}
      data-call={capable ? 'true' : undefined}
      data-bar={barLifted ? 'lifted' : undefined}
      data-faces-side={capable && call.layout === 'focus' && call.side === 'right' ? 'right' : undefined}
      // OD19: the big screen's face stands beside the thumbnails.
      data-thumbs={capable && !narrow && call.layout === 'focus' && shown.length > 1 && call.side === 'left' ? 'right' : undefined}
      data-phone-page={phoneCall.page ?? undefined}
      style={geometry.callStyle}
      {...callLayout.pageSwipe}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      <div
        ref={callLayout.stageRef}
        className={styles.stage}
        data-mode={effectiveMode}
        // The preview-only stage's CSS keys on None (docs/90 D2).
        data-vis={visibility}
        data-panel={sideOpen ? 'true' : 'false'}
        data-chrome={capable && !showChrome ? 'hidden' : undefined}
        style={{ '--cols': cols } as CSSProperties}
        onPointerDown={(e) => {
          callLayout.thumbDrag.onPointerDown(e);
          stageTaps.handlers.onPointerDown(e);
        }}
        onPointerMove={(e) => {
          callLayout.thumbDrag.onPointerMove(e);
          stageTaps.handlers.onPointerMove(e);
        }}
        onPointerUp={(e) => {
          callLayout.thumbDrag.onPointerUp(e);
          stageTaps.handlers.onPointerUp(e);
        }}
        onPointerCancel={(e) => {
          callLayout.thumbDrag.onPointerCancel(e);
          stageTaps.handlers.onPointerCancel(e);
        }}
        onClickCapture={callLayout.thumbDrag.onClickCapture}
      >
        <StageTiles
          tilesShown={tilesShown}
          previewOnly={previewOnly}
          shown={shown}
          attachments={attachments}
          effectiveMode={effectiveMode}
          focused={focused}
          phoneScreens={phoneScreens}
          cols={cols}
          rows={geometry.rows}
          fit={geometry.fit}
          fitEdges={geometry.fitEdges}
          own={own}
          ownLabel={ownLabel}
          showChrome={showChrome}
          capable={capable}
          call={call}
          faceOn={callLayout.faceOn}
          focus={focus}
          onAspect={callLayout.onAspect}
          mainConfig={mainConfig}
          smallConfig={smallConfig}
          audioOutput={sound.audioOutput}
          roomKey={roomKey}
          telemetryAllowed={telemetryAllowed}
          statsTile={statsTile}
          statsHost={rootEl}
          onTileMenu={menus.openTileMenu}
          onCloseStats={menus.closeStats}
          nativeTarget={nativeTarget}
          onNativeSurface={onNativeSurface}
          masterVolume={sound.masterVolume}
          masterMuted={sound.masterMuted}
          mergeFps={merged.fps}
          onMergeFrame={merged.onFrame}
          onPreviewVideo={setPreviewVideo}
        />
        {merged.element}
      </div>

      {capable && !phone && (
        <StagePeople
          faces={call.placement.column}
          shape={call.layout === 'tiles' ? 'tiles' : 'bubbles'}
          screens={callLayout.facesBeside ? geometry.facesPlan : undefined}
          avoid={geometry.bigFace ? [geometry.bigFace] : undefined}
          focus={call.layout === 'focus'}
          side={call.side}
          panel={sideOpen && !narrow}
          capacity={call.layout === 'tiles' ? Number.POSITIVE_INFINITY : columnCapacity(rootSize.height, bubblePx)}
          bubblePx={bubblePx}
          self={selfPerson && selfStreamId === null ? { size: selfFaceSize(false), right: SELF_SIDE_PX, bottom: selfBottomPx + selfLiftPx } : undefined}
          spots={call.focusSpots}
          thumbs={call.layout === 'focus' ? Math.max(0, shown.length - 1) : 0}
          bottomBand={bottomBandPx}
          onSpot={(person, spot) => call.setSpot('focus', person, spot)}
          isSpeaking={call.isSpeaking}
          canPlay={call.canPlay}
          hasMenu={hasFaceMenu}
          onMenu={openFaceMenu}
          onMore={() => setPanelOpen(true)}
        />
      )}

      <RoomCards
        status={status}
        ready={ready}
        target={target}
        everJoined={everJoined}
        errorKind={errorKind}
        secretRefused={secretRefused}
        endReason={endReason}
        endRequested={endRequested}
        removed={removed}
        hostShowsRemoved={!!onRemoved}
        dynamic={dynamic}
        ownId={ownId}
        hostedId={hostedId}
        ownRemoved={ownRemoved}
        leave={leave}
        exitLabel={exitLabel}
        joined={joined}
        visibility={visibility}
        previewOnly={previewOnly}
        attachmentCount={attachments.length}
        shownCount={shown.length}
        onShowAll={() => changeVis((s) => setVisibility(s, 'all', roomIds))}
        onChoose={chooseOpen}
        gatedOut={gatedOut}
        onEnterSecret={secret.openSecretPrompt}
        capable={capable}
        othersOnStage={callLayout.othersOnStage}
        aloneInCall={aloneInCall}
        canStartStreaming={canStartStreaming}
        startNeedsSecret={startNeedsSecret}
        obsArmedNow={obsArmedNow}
        startHere={startHere}
        desktopAction={desktopAction}
        obsOffered={obsOffered}
        obsPageHref={obs.pageHref}
        shareFromObs={shareActions.shareFromObs}
        sideOpen={sideOpen}
        code={code}
        copyLink={copyLink}
        canShare={canShare}
        shareLink={shareLink}
        narrow={narrow}
        inviteAskLine={inviteAskLine}
      />

      {/* R99 (docs/102 §5.2): a room that isn't a call has no call bar, so
          OBS's status while armed and not live is a pill at the top. */}
      {!capable && joined && obsStatus && <ObsStatusPill status={obsStatus} pageHref={obs.pageHref} onCancel={obs.disarm} />}

      {status === 'reconnecting' && retryNote && (
        <div className={styles.topPill}>
          <span className={styles.pulse} aria-hidden="true" />
          {retryNote}
        </div>
      )}

      {/* In a room with cameras these two are drawn above the call bar, by
          the bar (its `above`), so neither covers the other. */}
      {!capable && unmutePrompt}

      {phone && phoneCall.speaker && (
        <PhoneSpeaker
          face={phoneCall.speaker}
          video={phoneCall.plays(phoneCall.speaker.person)}
          hasMenu={hasFaceMenu(phoneCall.speaker.person)}
          onMenu={openFaceMenu}
          raised={sideOpen}
          liftPx={selfLiftPx}
        />
      )}
      {phone && phoneCall.people && (
        <PhonePeoplePage
          visible={phoneCall.people.visible}
          hidden={phoneCall.people.hidden}
          plays={phoneCall.plays}
          streams={(person) => person.streamIds.some((id) => shownIds.has(id))}
          isSpeaking={call.isSpeaking}
          hasMenu={hasFaceMenu}
          onMenu={openFaceMenu}
          onMore={() => setPanelOpen(true)}
          backLabel={phoneCall.twoPages ? (focused ? focused.label || 'stream' : 'stream') : null}
          onBack={() => phoneCall.setPage('stream')}
          sheet={sideOpen}
          tileHeightPx={phoneCall.tileHeightPx}
          underPx={phoneScreens?.facesTop}
        />
      )}
      {phoneScreens && (
        <PhoneScreenTabs
          screens={shown.map(({ attachment: a }) => ({ id: a.broadcastId, label: a.label || a.broadcastId }))}
          currentId={focused?.broadcastId ?? null}
          onPick={setFocusedId}
          topPx={phoneScreens.tabsTop}
        />
      )}
      {phone && phoneCall.twoPages && phoneCall.page && phoneCall.page !== 'screens' && (
        <PageDots page={phoneCall.page} onPage={phoneCall.setPage} raised={sideOpen} />
      )}

      {/* R91 (docs/95 D9): your own circle, in every layout and on both of a
          phone's pages. It never fades. Not while your preview is on your
          own screen (OD18): you are on the stage once. */}
      {selfPerson && selfStreamId === null && (
        <SelfFace
          person={selfPerson}
          speaking={call.isSpeaking(selfPerson)}
          micOff={hasVoice && !micLive}
          phone={phone}
          panel={sideOpen && !narrow}
          raised={sideOpen && narrow}
          bottomPx={selfBottomPx}
          liftPx={selfLiftPx}
        />
      )}

      {/* R97 (docs/100 D16): who asks to join, under the header. Not with
          People open (its Waiting section is the prompt), and never faded
          with the chrome. */}
      {capable && joined && !panelOpen && (
        <KnockPrompt
          knocks={admission.knocks}
          phone={narrow}
          onLetIn={admission.letIn}
          onDecline={admission.decline}
          onSeeWho={() => setPanelOpen(true)}
        />
      )}

      {/* R89 (docs/93 D17): a room with cameras has the call bar where the
          voice dock would sit; every other room keeps the dock (OD16). */}
      {capable && (
        <CallBar
          actions={voice.actions}
          hasVoice={hasVoice}
          onJoinVoice={callVoice.joinListening}
          onUnmute={callVoice.unmute}
          onShareScreen={canStartStreaming ? startHere : null}
          onShareDesktop={desktopAction ? shareActions.shareFromDesktop : null}
          onShareObs={obsOffered ? shareActions.shareFromObs : null}
          obsNote={obsShareNote(obs.key?.broadcastId ?? null)}
          obs={shareActions.barObs}
          onLeave={leaveRoom}
          hidden={!showChrome}
          popover={barPopover}
          onPopover={setBarPopover}
          onBusyChange={setBarBusy}
          windowWidthPx={rootSize.width}
          onAboveBox={onAboveBox}
          sharing={sharing ? (share.phase === 'sharing' ? 'on' : 'busy') : ownIsObs || companionId !== null ? 'on' : null}
          onStopSharing={sharing ? stopSharing : ownIsObs ? shareActions.stopObsSharing : desktop.stopCompanion}
          sharingFrom={sharing ? undefined : ownIsObs ? SHARING_FROM_OBS : companionId !== null ? SHARING_FROM_DESKTOP : undefined}
          waiting={waitingCount}
          onOpenPeople={() => setPanelOpen(true)}
          panel={sideOpen && !narrow}
          narrow={narrow}
          raised={sideOpen && narrow}
          lifted={barLifted}
          above={
            toastEl || listeningLine || unmutePrompt ? (
              <>
                {toastEl}
                {listeningLine}
                {unmutePrompt}
              </>
            ) : undefined
          }
        />
      )}
      {/* A phone keeps the thumb bar over the stage; on a wider screen
          voice is in the footer row (voiceSlot). */}
      {narrow && !capable && hasVoice && (joined || status === 'reconnecting') && (
        <VoiceThumbBar actions={voice.actions} raised={sideOpen} />
      )}
      {narrow && voiceInvite}

      {!capable && toastEl}

      {chromeReady && (header ? (
        header({
          code,
          streaming,
          watching,
          inCall,
          panelOpen,
          togglePanel,
          sideOpen,
          voiceButton,
          copyLink,
          linkCopied,
          creatorBadge,
          showChrome,
        })
      ) : (
        <RoomHeaderBar
          showChrome={showChrome}
          sideOpen={sideOpen}
          code={code}
          shareable={shareable}
          linkCopied={linkCopied}
          shareLink={shareLink}
          copyLink={copyLink}
          creatorBadge={creatorBadge}
          streaming={streaming}
          watching={watching}
          inCall={inCall}
          voiceButton={voiceButton}
          waitingCount={waitingCount}
          panelOpen={panelOpen}
          togglePanel={togglePanel}
        />
      ))}

      {chromeReady && (
        <RoomFooter
          showChrome={showChrome}
          sideOpen={sideOpen}
          visOpen={visOpen}
          onVisOpenChange={setVisOpen}
          voiceSlot={voiceSlot}
          voiceCentred={voiceFit === 'centre'}
          footerRef={footerRef}
          footerLeftRef={footerLeftRef}
          footerRightRef={footerRightRef}
          capable={capable}
          screensSwitch={screensSwitch}
          callScreens={callScreens}
          setCallScreens={setCallScreens}
          mode={mode}
          setMode={setMode}
          visibility={visibility}
          streams={numbered}
          shownIds={shownIds}
          ownId={ownId}
          preview={own?.preview != null}
          onVisibility={(v) => changeVis((s) => setVisibility(s, v, roomIds))}
          onToggleStream={(id) => changeVis((s) => toggleStream(s, id, roomIds))}
          compact={compact}
          preset={preset}
          presetMenu={presetMenu}
          setPresetMenu={setPresetMenu}
          presetButtonRef={presetButtonRef}
          masterVolume={sound.masterVolume}
          masterMuted={sound.masterMuted}
          setMaster={sound.setMaster}
          muteMaster={sound.muteMaster}
          setMasterOpen={sound.setMasterOpen}
          footerActions={footerActions}
          footerExit={footerExit}
          statsShown={statsTarget !== null}
          statsOpen={statsTile !== null}
          toggleStats={toggleStats}
          menuOpen={menu != null}
          setMenu={setMenu}
          menuButtonRef={menuButtonRef}
          isFullscreen={isFullscreen}
          toggleFullscreen={toggleFullscreen}
          leaveRoom={leaveRoom}
        />
      )}

      {panelOpen && snapshot && (
        <div data-testid="room-panel-wrap">
          <RoomPanel
            sheet={narrow}
            snapshot={snapshot}
            nickname={shownNickname}
            onClose={() => setPanelOpen(false)}
            onDetach={(id) => (own && id === own.broadcastId ? detachOwn() : commands.detach(id))}
            onSetNickname={submitNickname}
            onEndRoom={endRoom}
            confirmingEnd={confirmingEnd}
            onConfirmingEndChange={setConfirmingEnd}
            ownBroadcastId={own?.broadcastId ?? null}
            // R99 (docs/102 D6): while OBS is armed, its pill is the share;
            // a hop from here would leave this room armed for the next visit.
            onStartStreaming={canStartStreaming && !obsArmedNow ? startHere : null}
            startNeedsSecret={startNeedsSecret}
            desktopAction={canStartStreaming && !obsArmedNow ? desktopAction : null}
            obsAction={
              obsOffered && !obsArmedNow
                ? {
                    href: obs.pageHref,
                    onClick: (e) => {
                      e.preventDefault();
                      shareActions.shareFromObs();
                    },
                  }
                : null
            }
            voice={hasVoice ? { actions: voice.actions } : undefined}
            call={capable}
            ask={
              capable && admission.known
                ? {
                    on: admission.on,
                    keeper: admission.keeper,
                    staticRoom: !dynamic,
                    knocks: admission.knocks,
                    knocksAt: admission.knocksAt,
                    answerLine: admission.answerLine,
                    onLetIn: admission.letIn,
                    onDecline: admission.decline,
                    onLetEveryoneIn: admission.letEveryoneIn,
                    onSetAsk: admission.setAsk,
                    onRemove: (pid: number) => void commands.remove(pid),
                  }
                : undefined
            }
            safety={{
              reports: safety.reports,
              personBlocked: safety.blocks.person,
              streamBlocked: (id) => safety.blockedStreams.has(id),
              voiceBlocked: safety.blocks.voice,
              onReportPerson: safety.reportPerson,
              onBlockPerson: safety.blockPerson,
              onUnblock: safety.blocks.unblockPerson,
              onReportStream: safety.reportStream,
              onBlockStream: safety.blockStream,
              onReportVoiceUser: safety.reportVoiceUser,
              onBlockVoiceUser: safety.blockVoiceUser,
            }}
          />
        </div>
      )}
      {faceMenu && faceMenuPerson && (
        <FaceMenu
          person={faceMenuPerson}
          parts={call.menuParts(faceMenuPerson)}
          x={faceMenu.x}
          y={faceMenu.y}
          actions={voice.actions}
          onToggleHidden={() => call.toggleHidden(faceMenuPerson)}
          onToggleDocked={call.toggleDocked}
          onBack={(home) => call.setSpot(home === 'column' ? 'focus' : 'tile', faceMenuPerson, null)}
          onClose={closeFaceMenu}
          safety={faceSafety(faceMenuPerson)}
        />
      )}
      {safety.sheet}

      {menu && (
        <ContextMenu
          items={menuItems}
          x={menu.x}
          y={menu.y}
          anchor="bottom-right"
          anchorRef={menuButtonRef}
          sheet={menuSheet}
          onClose={() => setMenu(null)}
        />
      )}
      {presetMenu && (
        <ContextMenu
          items={presetMenuItems(preset, setPreset)}
          x={presetMenu.x}
          y={presetMenu.y}
          anchor="bottom-right"
          anchorRef={compact ? menuButtonRef : presetButtonRef}
          sheet={menuSheet}
          onClose={() => setPresetMenu(null)}
        />
      )}

      {!ready && (
        <NicknamePrompt
          initial={identity.linkPrefill ?? ''}
          onSubmit={identity.chooseNickname}
          onSkip={identity.skipNickname}
        />
      )}
      {editingNick && (
        <NicknamePrompt initial={shownNickname} editing onSubmit={submitNickname} onCancel={() => setEditingNick(false)} />
      )}
      {secret.secretPromptOpen && (
        <AttachSecretPrompt
          checking={secret.secretChecking}
          error={secret.secretError}
          onSubmit={(s) => void secret.submitSecretPrompt(s)}
          onCancel={secret.cancelSecretPrompt}
        />
      )}
      {shareControls?.overlays}
      <StartStreamDialog start={startStream} share={share} capable={capable} />
      {share.prompt}
      {camera.terms.open && (
        <TermsPromptModal lead={CAMERA_TERMS_LEAD} onCancel={camera.terms.cancel} onAccept={camera.terms.accept} />
      )}

      <ServerIndicator />
    </div>
    </PortalHost>
    </RoomCameraProvider>
  );
}

// The `#/room/<code>` route: a participant joining by link.
// The grant, if the link carried one, was moved into session storage by
// App.tsx before this mounted (grantHandoff.ts).
//
// R91 CL9 (docs/95 §5.10): the page looks at the room before joining it
// (CallGate). A call gets the lobby; anything else, and a relay that has no
// peek, goes to the room view as before. A tab holding a grant for the room
// (the person who started the call reloading, a native app's "Open room
// view") skips the look: it was handed the room. Leaving a call shows the
// after-call screen, and Rejoin from it joins directly.
//
// R97 (docs/100 §5.3, D17): in a call that asks, the lobby knocks; a Let in
// stashes the pass as the tab's grant and mounts the room view with it, as
// Join call mounts it, with no reload. A reload of that tab holds the grant
// and so joins without a look. Removed by a keeper (D13), the page shows the
// removed card, whose Ask to join is the lobby again (the pass is revoked).
export function RoomScreen({ code, linkNickname = null }: { code: string; linkNickname?: string | null }) {
  const target = useMemo<RoomTarget>(() => ({ kind: 'join', code }), [code]);
  const [grant, setGrant] = useState(() => readGrant(code));
  // R74 (docs/76 item 43.6, OD18): an opt-out holds for this room, its tiles
  // included. One key per screen: tiles and the broadcaster's embedded room
  // never name a stream of their own. The room dials a macrotask later, so
  // this runs first.
  useEffect(() => enterStream(roomStreamKey({ kind: 'join', code })), [code]);
  const [phase, setPhase] = useState<'gate' | 'room' | 'left' | 'removed' | 'passCheck' | 'passUnreachable'>(() =>
    grant === null && peekSupported() ? 'gate' : 'room',
  );
  // A static room's removed card names its keepers, not a creator.
  const [removedStatic, setRemovedStatic] = useState(false);
  // The name the lobby settled: a string, null for a guest, or undefined
  // where the room view asks as it always has.
  // Coming back from a desktop-app hop, it is the name from before it.
  const [preset, setPreset] = useState<string | null | undefined>(() => readRoomRejoin(code));
  useEffect(clearRoomRejoin, []);
  if (phase === 'gate') {
    return (
      <CallGate
        code={code}
        linkNickname={linkNickname}
        onDirect={() => setPhase('room')}
        onJoin={(nickname) => {
          setPreset(nickname);
          setPhase('room');
        }}
        onAdmitted={(nickname, passHex) => {
          stashGrant(code, { kind: 'pass', passHex });
          setGrant({ kind: 'pass', passHex });
          setPreset(nickname);
          setPhase('room');
        }}
      />
    );
  }
  if (phase === 'passCheck') {
    // The pass was refused on the first dial. A peek tells the network from
    // the relay: an answer means the refusal was the pass's own.
    const dropPass = () => {
      clearGrant(code);
      setGrant(null);
      setPreset(undefined);
      setPhase('gate');
    };
    return <PassCheck code={code} onAnswered={dropPass} onUnreachable={() => setPhase('passUnreachable')} />;
  }
  if (phase === 'passUnreachable') {
    return (
      <OutcomeCard title={PASS_CHECK_TITLE} body={PASS_CHECK_BODY} testId="pass-unreachable">
        <Button onClick={() => setPhase('room')}>{RETRY_LABEL}</Button>
        <Button
          variant="secondary"
          onClick={() => {
            clearGrant(code);
            setGrant(null);
            setPreset(undefined);
            setPhase('gate');
          }}
        >
          {LOBBY_ASK_LABEL}
        </Button>
      </OutcomeCard>
    );
  }
  if (phase === 'removed') {
    return (
      <OutcomeCard title={REMOVED_TITLE} body={removedBody(removedStatic)} testId="call-removed">
        <Button
          onClick={() => {
            setPreset(undefined);
            setPhase(peekSupported() ? 'gate' : 'room');
          }}
        >
          {LOBBY_ASK_LABEL}
        </Button>
      </OutcomeCard>
    );
  }
  if (phase === 'left') {
    return (
      <CallEnded
        code={code}
        onRejoin={() => {
          // The name in use now: a rename in the call was saved, and a guest
          // with none stays a guest.
          setPreset((prev) => (loadNickname() !== null ? undefined : prev === null ? null : undefined));
          setPhase('room');
        }}
      />
    );
  }
  return (
    <RoomView
      target={target}
      grant={grant}
      presetNickname={preset}
      linkNickname={linkNickname}
      onLeftCall={() => setPhase('left')}
      onPassRefused={() => {
        // Check before dropping it: a network blip fails the first dial too.
        if (peekSupported()) setPhase('passCheck');
      }}
      onRemoved={(staticRoom) => {
        // The pass is revoked (D13): the next way in is asking again.
        if (readGrant(code)?.kind === 'pass') clearGrant(code);
        setGrant((g) => (g?.kind === 'pass' ? null : g));
        setRemovedStatic(staticRoom);
        setPhase('removed');
      }}
      onStartStreaming={() => {
        // Carry a room link's relay: without it the route drops the override
        // and the broadcast would publish to the default relay.
        window.location.hash = `#/broadcast${relayQuerySuffix()}`;
      }}
    />
  );
}

// The pass check: one peek of the room. Any answer (the room, or its end)
// means the relay is reachable and refused the pass; no answer is the
// network's, and the pass is kept.
function PassCheck({ code, onAnswered, onUnreachable }: { code: string; onAnswered: () => void; onUnreachable: () => void }) {
  useRoomPeek(code, { onPeek: onAnswered, onEnded: onAnswered, onUnavailable: onUnreachable }, true);
  return null;
}
