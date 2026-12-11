import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import styles from './room.module.css';
import { Button } from '../../ui/Button';
import { GlassPanel } from '../../ui/GlassPanel';
import { IconButton } from '../../ui/IconButton';
import { QrCode } from '../../ui/QrCode';
import { ContextMenu, type MenuItem } from '../../ui/ContextMenu';
import { Toast } from '../../ui/Toast';
import { VolumeControl } from '../../ui/VolumeControl';
import {
  FitIcon,
  FocusIcon,
  FullscreenExitIcon,
  FullscreenIcon,
  GridIcon,
  LeaveIcon,
  MoreIcon,
  PeopleIcon,
  ScreenIcon,
  ObsIcon,
  SpeakerIcon,
  CloseIcon,
  StatsIcon,
} from '../../ui/Icons';
import { PRESETS, presetConfig, presetLabel, type PresetId } from '../viewer/playbackPresets';
import { useAutoHide } from '../../lib/useAutoHide';
import { NARROW_QUERY, PORTRAIT_PHONE_QUERY, useCompact, useMediaMatch } from '../../lib/useMediaMatch';
import { useTouch } from '../../lib/touch';
import { noteLeft } from '../../lib/leftNote';
import { useStageGestures } from '../../lib/stageGestures';
import { gridShape } from './gridShape';
import { useElementSize } from '../../lib/useElementSize';
import { useFullscreen } from '../../lib/useFullscreen';
import { useHotkey } from '../../lib/useHotkey';
import { useEscape } from '../../lib/useEscape';
import { useWakeLock } from '../../lib/useWakeLock';
import { buildRoomLink, canShareLinks, nonDefaultRelayOrigin, relayQuerySuffix, shareLinkOrCopy } from '../../lib/shareLink';
import {
  buildDesktopBroadcastLink,
  claimAutomaticHandoff,
  desktopHandoffOffered,
  launchDesktopLink,
  loadHandoffAuto,
} from '../../lib/desktopLink';
import { useTransportStore } from '../../state/transportStore';
import { HOME } from '../../routing';
import {
  ROOM_CLIENT_WEB_BROADCASTER,
  ROOM_CLIENT_WEB_VIEWER,
  ROOM_COMMAND_ATTACH,
  MAX_ROOM_LABEL_LEN,
  ROOM_DETACH_REASON_CREATOR,
  ROOM_DETACH_REASON_PUBLISHER,
  ROOM_PARTICIPANT_FLAG_STREAMING,
  type RoomAttachment,
} from '../../transport/wire';
import { KnockPrompt } from './ask/KnockPrompt';
import { useAdmission } from './ask/useAdmission';
import askStyles from './ask/ask.module.css';
import { useDesktopShare } from './screen/useDesktopShare';
import { OutcomeCard } from './lobby/KnockFlow';
import { LOBBY_ASK_LABEL, PASS_CHECK_BODY, PASS_CHECK_TITLE, REMOVED_TITLE, RETRY_LABEL, removedBody } from './lobby/lobbyCopy';
import { CodeChip, RoomCountChip } from '../../ui/Chips';
import type { RoomFailureKind, RoomTarget } from '../../transport/room-session';
import { bytesToHex } from '../../transport/connection';
import {
  isDynamicRoom,
  isRoomCreator,
  mayAttach,
  roomHasCameras,
  roomHasVoice,
  roomUnderstandsAsk,
  useRoomStore,
} from '../../state/roomStore';
import { ServerIndicator } from '../servers/ServerIndicator';
import { NicknamePrompt } from './NicknamePrompt';
import { CallGate } from './lobby/CallGate';
import { CallEnded } from './lobby/CallEnded';
import { peekSupported, useRoomPeek } from './lobby/useRoomPeek';
import { RoomPanel } from './RoomPanel';
import { CreatorBadge } from './CreatorBadge';
import { OwnPreviewTile, RoomTile } from './RoomTile';
import { RoomAudioMixer } from './roomAudio';
import {
  ATTACH_GATED_CARD,
  ATTACH_GATED_PILL,
  ATTACH_REFUSED_CARD,
  ALL_SCREENS_LABEL,
  CALL_STARTING,
  COPY_LINK_LABEL,
  EMPTY_ROOM_CARD,
  HIDDEN_CARD,
  INVITE_ASK_ON,
  INVITE_ASK_UNSUPPORTED,
  INVITE_CARD,
  INVITE_SCAN,
  LEAVE_LABEL,
  LINK_COPIED_TOAST,
  MIC_SETTINGS_MENU_LABEL,
  NONE_CHOSEN_CARD,
  ONE_BIG_LABEL,
  OWN_REMOVED_CARD,
  SCREENS_LABEL,
  SHARE_LINK_LABEL,
  SHARING_FROM_DESKTOP,
  SHARING_FROM_OBS,
  OBS_CANCEL_LABEL,
  OBS_NO_KEY_BODY,
  OBS_NO_KEY_TITLE,
  OBS_PAGE_LABEL,
  OBS_WAITING_TITLE,
  START_FROM_OBS_LABEL,
  obsLeftToast,
  obsShareNote,
  obsStoppedToast,
  obsWaitingBody,
  peopleWaitingLabel,
  callErrorCard,
  endedCard,
  errorCard,
  rejectionToast,
  removalToast,
} from './roomCopy';
import {
  loadCallScreens,
  loadNickname,
  loadRoomAllMode,
  loadRoomMasterMuted,
  loadRoomMasterVolume,
  loadRoomMode,
  loadRoomPicks,
  loadRoomPreset,
  loadVideosOff,
  sanitizeNickname,
  sanitizeRoomText,
  saveCallScreens,
  saveNickname,
  saveRoomAllMode,
  saveRoomMasterMuted,
  saveRoomMasterVolume,
  saveRoomMode,
  saveRoomPicks,
  saveRoomPreset,
  saveVideosOff,
  type CallScreens,
  type RoomAllMode,
  type RoomMode,
  type RoomVisibility,
} from './roomPrefs';
import {
  numberStreams,
  revealStream,
  setVisibility,
  shownStreams,
  toggleStream,
  toggleStreamByKey,
  visibilityOf,
  type VisState,
} from './roomVisibility';
import { VisibilityControl } from './VisibilityControl';
import { DEFAULT_ASPECT, aspectChanged, clampAspect, fitLayout, type FitResult } from './fitLayout';
import type { TileEdges } from './RoomTile';
import { clearGrant, readGrant, stashGrant, stashPass, type RoomGrant } from './grantHandoff';
import { AttachSecretPrompt } from './AttachSecretPrompt';
import { stashRoomReturn } from './roomReturn';
import { useRoomSession, type RoomCommands } from './useRoomSession';
import { useRoomVoice } from './voice/useRoomVoice';
import { useCallVoice } from './voice/useCallVoice';
import { LISTENING_LINE, callVoiceNotice } from './voice/voiceCopy';
import { RoomCameraProvider, useRoomCameraHost } from './camera/RoomCamera';
import { CAMERA_TERMS_LEAD } from './camera/cameraCopy';
import { TermsPromptModal } from '../broadcaster/PublishPrompts';
import { VoiceButton, VoiceDock, VoiceInvite, VoiceThumbBar } from './voice/VoicePanel';
import { inVoice, micOff, useVoiceStore } from './voice/voiceStore';
import { loadTalkModeChosen, loadVoiceHintSeen, saveVoiceHintSeen } from './voice/voicePrefs';
import { enterStream, roomStreamKey } from '../pop/switch';
import { CallBar, type BarPopover } from './stage/CallBar';
import { useRoomScreenShare } from './screen/useRoomScreenShare';
import { useObsShare } from './screen/useObsShare';
import { FaceMenu } from './stage/FaceMenu';
import { PageDots, PhonePeoplePage, PhoneScreenTabs, PhoneSpeaker } from './stage/PhoneCall';
import { usePageSwipe, usePhoneCall } from './stage/phonePages';
import { PHONE_SCREENS_GAP_PX, phoneScreensLayout, stepScreen } from './stage/phoneScreens';
import { labelBox, pictureRect, screenFacesPlan, sharerFaceBox } from './stage/screenFaces';
import { SelfFace } from './stage/SelfFace';
import { StagePeople } from './stage/StagePeople';
import {
  BUBBLE_PX,
  COLUMN_BOTTOM_PX,
  GUTTER_PX,
  PHONE_BUBBLE_PX,
  PHONE_THUMB_FACE_PX,
  THUMB_HEIGHT_PX,
  LIFTED_CHROME_BOTTOM,
  THUMB_WIDTH_PX,
  SELF_CHIP_CLEAR_PX,
  SELF_SIDE_PX,
  COLUMN_GAP_PX,
  COLUMN_TOP_PX,
  callBarLifted,
  tileFacePx,
  columnCapacity,
  faceMenuHasParts,
  focusBubbleSize,
  selfFaceSize,
  type StagePerson,
} from './stage/stagePeople';
import stageStyles from './stage/stage.module.css';
import { tileFace } from './stage/TileFace';
import { useCallStage } from './stage/useCallStage';
import { useEdgeDrag } from './stage/useEdgeDrag';
import { voiceFooterFit, type VoiceFooterFit } from './footerFit';
import { useCallTelemetryGate } from './telemetryConsent';
import { useCallTelemetry } from './useCallTelemetry';

// The viewer's idle period (ViewerScreen CONTROL_IDLE_MS): the dock fades
// after the same 3 s.
const CONTROL_IDLE_MS = 3000;
const TOAST_MS = 4000;
// How long a broadcaster's leave waits for the relay to confirm its Detach
// before closing the session anyway: a silent relay must not keep them in.
export const LEAVE_DETACH_TIMEOUT_MS = 2000;
const NO_ATTACHMENTS: RoomAttachment[] = [];
// What the web broadcaster brings into the room: its
// running broadcast (attached with the resume token as proof), the local
// preview for its own tile, and the controls that ride on that tile.
export interface OwnBroadcast {
  broadcastId: string;
  resumeTokenHex: string;
  // No label of its own: the stream is labelled with the participant's
  // nickname (RoomView's attach effect).
  // Bumped after a publish auto-resume: the relay's grace GC may have seen
  // the publisher die, and the attach is re-sent (idempotent) to be sure.
  attachEpoch: number;
  preview: MediaStream | null;
  // Controls for the own tile's glass bar. Null renders no bar: the
  // broadcaster page keeps Stop / Settings / Stats in its own topbar and
  // Detach in the panel.
  controls: ReactNode | null;
  onDetach: () => void;
}

// What a custom header (RoomViewProps.header) gets from the room view: the
// broadcaster page renders its own live topbar over the room's stage and
// needs only the room's figures and the panel toggle from here.
export interface RoomHeaderContext {
  code: string;
  streaming: number;
  watching: number;
  panelOpen: boolean;
  togglePanel: () => void;
  // Whether a panel holds the right-hand column (the people panel, or the
  // voice panel pinned or as the phone sheet): the header gives it room.
  sideOpen: boolean;
  // R81: the Voice button (with its one-time hint), or null in a room
  // without voice; the host places it beside its people toggle.
  voiceButton: ReactNode;
  // The room chip's copy (the room link), and its "Copied" flash.
  copyLink: () => void;
  linkCopied: boolean;
  // The Creator chip with its help, or null when this session is not the
  // creator; the host places it beside its room pill.
  creatorBadge: ReactNode;
  // The overlays' fade state; the header follows it.
  showChrome: boolean;
}

export interface RoomViewProps {
  target: RoomTarget;
  grant?: RoomGrant | null;
  own?: OwnBroadcast | null;
  // Leaving the room. The route version goes home; the broadcaster returns
  // to its live page with the broadcast still running.
  onLeave?: () => void;
  // R99 (docs/102 D9): the OBS page's Create a new room. The room is minted
  // from the OBS broadcast, and this tab keeps it in the room from then on
  // (useObsShare), as Share from OBS does.
  obsArmed?: boolean;
  // R91 CL9 (docs/95 §5.10): leaving a call by its Leave button, where the
  // host has an after-call screen to show. Called in place of going home,
  // with the room's code; never for a room without cameras, never beside
  // onLeave, and never for an ending the person did not choose.
  onLeftCall?: (code: string) => void;
  // Viewer only: "start streaming here".
  onStartStreaming?: () => void;
  // The nickname question already answered elsewhere — the broadcaster
  // arriving from a room's "start streaming here" (roomReturn.ts). A string
  // is the nickname; null means "a guest, and stay one"; undefined asks as
  // usual (remembered nickname, else the prompt).
  presetNickname?: string | null;
  // A `?nick=` link's name (linkNickname.ts): with no remembered nickname,
  // the prompt opens prefilled with it. A remembered one and presetNickname
  // win.
  linkNickname?: string | null;
  // Replaces the room's own header overlay (code · counts · copy · voice ·
  // people) — the broadcaster's topbar (direction A). It renders inside
  // the stage's coordinate space; the panel offset and the fade are the
  // caller's to apply from the context.
  header?: (ctx: RoomHeaderContext) => ReactNode;
  // A host's own actions in the room's footer, so they sit where every
  // stage view keeps its actions (bottom right): footerActions before ⋮
  // (the broadcaster's stats and settings), footerExit just left of Leave
  // (its Stop broadcast).
  footerActions?: ReactNode;
  footerExit?: ReactNode;
  // R97 (docs/100 D13): a keeper removed this participant. The host shows
  // the removed card (with Ask to join); without it the view shows its own.
  // `staticRoom`: the room has no creator (its keepers hold its secret).
  onRemoved?: (staticRoom: boolean) => void;
  // R97 (docs/100 D26, §5.5): the tab's pass was refused before this view
  // ever joined — its open period ended, it was revoked, or it is not this
  // room's. The host drops it and asks again; without a host the failure
  // card shows as for any refusal.
  onPassRefused?: () => void;
}

// The root font size in px: the chrome bands are in rem (docs/87 D10).
function rootFontPx(): number {
  if (typeof document === 'undefined') return 16;
  const px = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(px) && px > 0 ? px : 16;
}

// A new mixer at the remembered master level and mute.
function openMixer(): RoomAudioMixer {
  const mixer = new RoomAudioMixer();
  mixer.setMasterVolume(loadRoomMasterVolume());
  mixer.setMasterMuted(loadRoomMasterMuted());
  return mixer;
}

// The cinematic dock. Video edge to edge, a header and a footer overlay that
// fade after the viewer's idle period, an optional people-and-chat panel that
// stays until closed. Two choices in the footer: the layout — grid or fit
// (every POV shown, all mixed), focus (one large + the rest small in a glass
// strip, focused audio only) — and what is shown (R86, docs/90): all
// streams, the ones chosen, or none (no media sessions at all; the control
// session stays).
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
  footerActions,
  footerExit,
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

  // The nickname, asked once before the first dial and remembered — or
  // handed in by the hop from a room (presetNickname), which never asks. A
  // remembered name wins over a link's; with none, the link's name only
  // prefills the prompt, so nobody joins under a forwarded link's name
  // unasked.
  const [nickname, setNicknameState] = useState<string | null>(() => {
    if (presetNickname !== undefined) return presetNickname && sanitizeNickname(presetNickname);
    return loadNickname();
  });
  const [linkPrefill] = useState(() => (presetNickname === undefined && nickname === null ? linkNickname : null));
  const [guest, setGuest] = useState(presetNickname === null);
  const [editingNick, setEditingNick] = useState(false);
  // The Creator chip's help (CreatorBadge); open counts as an overlay.
  const [creatorHelpOpen, setCreatorHelpOpen] = useState(false);
  const ready = nickname !== null || guest;

  // Share screen from the room itself (docs/93 D18 as revised 2026-12-05):
  // the screen is attached through this view's own room session, so voice
  // and the camera go on. `own` is the broadcaster page's broadcast when this
  // view is embedded there, else the screen shared from here, if any.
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

  // A secret typed inside the room (the gated-static case below) wins
  // over whatever grant we arrived with. The grant rides RoomHello, so this
  // is a re-dial, not a command — useRoomSession keys its dial on it.
  const [attachSecret, setAttachSecret] = useState<string | null>(null);
  const [secretPromptOpen, setSecretPromptOpen] = useState(false);
  // Bumped on every submitted secret, so re-submitting the SAME one still
  // re-dials: after a refused key that is the one thing the participant can
  // usefully do (they may have fixed a typo back to the same string, or the
  // room's secret may have been rotated since).
  const [dialNonce, setDialNonce] = useState(0);
  const effectiveGrant: RoomGrant | null =
    attachSecret === null ? grant : { kind: 'attach', secret: attachSecret };

  // The mixer: one AudioContext, one master gain, opened on
  // the first tile shown (or the first voice join) and closed with the screen.
  const mixerRef = useRef<RoomAudioMixer | null>(null);
  mixerRef.current ??= openMixer();
  useEffect(() => {
    const mixer = mixerRef.current;
    return () => {
      mixer?.dispose();
      mixerRef.current = null;
    };
  }, []);

  // R79 room voice: the client lives with the room view, not the panel (the
  // panel unmounts when closed; a call must not).
  const commandsRef = useRef<RoomCommands | null>(null);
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
    grant: effectiveGrant,
    dialNonce,
    voiceEvents: voice.events,
    cameraEvents: camera.events,
    telemetryEvents: callTelemetry.events,
    askEvents,
  });
  commandsRef.current = commands;

  // Attach (and re-attach) the broadcaster's own broadcast. Idempotent on the
  // relay: a mint's first snapshot already carries it, and a reconnected
  // broadcaster must re-attach before it can detach.
  const joined = status === 'joined';
  // F18 (P3): until the room has joined once there is nothing to control,
  // so a guest's connecting spinner or error card stands alone, without the
  // room's header and footer. A broadcaster in a room keeps them (Stop and
  // their own identity ride on them), and so does a room being minted: it
  // exists, and its creator may pick what to show before its first state.
  const [everJoined, setEverJoined] = useState(false);
  if (joined && !everJoined) setEverJoined(true);
  const chromeReady = everJoined || own != null || target.kind === 'mint';
  const attachOk = mayAttach(snapshot);
  const ownId = own?.broadcastId ?? null;
  const ownToken = own?.resumeTokenHex ?? null;
  // The stream is labelled with our nickname, always — the relay's form of
  // it once we have one (a guest's assigned name, a de-duplicating suffix),
  // else ours. A rename changes this and the effect re-sends the attach,
  // which refreshes the label on the relay.
  const you = snapshot?.participants.find((p) => p.id === snapshot.yourId) ?? null;
  const shownNickname = you?.nickname ?? nickname ?? '';
  const ownLabel = sanitizeRoomText(shownNickname, MAX_ROOM_LABEL_LEN);
  const ownEpoch = own?.attachEpoch ?? 0;
  // Set by a leave that is taking our stream out first (leaveRoom below); a
  // publish auto-resume meanwhile must not put it back.
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (leaving || !joined || !attachOk || ownId === null || ownToken === null) return;
    commands.attach(ownId, ownToken, ownLabel);
  }, [leaving, joined, attachOk, ownId, ownToken, ownLabel, ownEpoch, commands]);

  // We are in a gated static room that withheld the attach grant, so the
  // effect above sends nothing and our stream stays out of the room. No
  // CommandRejected explains it (none was provoked), so this state is its own
  // visible form: a card when the stage is empty, a pill otherwise, both
  // offering the secret.
  const gatedOut = joined && snapshot !== null && !attachOk && ownId !== null;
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

  // R86 (docs/90): what is shown — None (global, as Hide videos was) and
  // this room's picks, with the room they belong to (D5). One state, changed
  // only through roomVisibility's transitions, so two in one event (a layout
  // pick, then a reveal) compose; each fact is saved from the state, so once
  // per change whatever made it. When the room becomes known or changes, its
  // picks are loaded (adjusted during render, like the fit result below) —
  // except a choice made before a mint's first state, which is this room's
  // and carries over. Keyed by the code in lower case, as the grant handoff
  // is: a link's code may be typed in either case before the relay's own
  // form of it arrives.
  const code = snapshot?.code ?? (target.kind === 'join' ? target.code : '');
  const picksKey = code.toLowerCase();
  const [visState, setVisState] = useState<VisState & { key: string; touched: boolean }>(() => ({
    key: picksKey,
    touched: false,
    videosOff: loadVideosOff(),
    picks: loadRoomPicks(picksKey),
  }));
  let vis = visState;
  if (visState.key !== picksKey) {
    const carried = visState.key === '' && visState.touched;
    vis = { ...visState, key: picksKey, picks: carried ? visState.picks : loadRoomPicks(picksKey) };
    setVisState(vis);
  }
  const visibility: RoomVisibility = visibilityOf(vis);
  const updateVis = useCallback((change: (s: VisState) => VisState) => {
    setVisState((prev) => {
      const next = change(prev);
      if (next === prev) return prev;
      return { key: prev.key, touched: prev.touched || next.picks !== prev.picks, videosOff: next.videosOff, picks: next.picks };
    });
  }, []);
  useEffect(() => saveVideosOff(vis.videosOff), [vis.videosOff]);
  useEffect(() => saveRoomPicks(vis.key, vis.picks), [vis.key, vis.picks]);
  const [visOpen, setVisOpen] = useState(false);

  // Layout mode, persisted. A phone lays out every mode, as a desktop does;
  // only a camera room's phone call is Focus (below, docs/93 CM6).
  // allMode is the last all-POV mode chosen (grid or fit), where 0 returns
  // to (docs/87 D2).
  // Mobile review F5: with nothing saved, a portrait phone starts in Fit,
  // which stacks the streams and keeps each name on its video.
  const [initialMode] = useState<RoomMode>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PORTRAIT_PHONE_QUERY).matches
      ? 'fit'
      : 'grid',
  );
  const [mode, setModeState] = useState<RoomMode>(() => loadRoomMode(initialMode));
  const [allMode, setAllMode] = useState<RoomAllMode>(() => {
    const m = loadRoomMode(initialMode);
    return m === 'grid' || m === 'fit' ? m : loadRoomAllMode(initialMode === 'fit' ? 'fit' : 'grid');
  });
  const narrow = useMediaMatch(NARROW_QUERY);
  // The controls' phone forms: narrow, or a phone on its side (mobile
  // review F4). `narrow` alone still decides the panel and the call layout.
  const compact = useCompact();
  const touch = useTouch();
  // Mobile review F7: on a touch phone ⋮ is a bottom sheet.
  const menuSheet = touch && compact;
  // R91 (docs/95 D8): a room with cameras has no layout segment. Its stage
  // arranges itself, and the one choice left, with two or more screens on
  // it, is all of them or one big (gawk:call-screens). Such a room never
  // writes the layout above, and what is stored there does not reach it.
  const camerasRef = useRef(false);
  const [callScreens, setCallScreensState] = useState<CallScreens>(loadCallScreens);
  const setCallScreens = useCallback(
    (next: CallScreens) => {
      setCallScreensState(next);
      saveCallScreens(next);
      // As picking a layout does (D8 of docs/90): it leaves None.
      updateVis((s) => revealStream(s, null));
    },
    [updateVis],
  );
  const setMode = useCallback(
    (next: RoomMode) => {
      if (camerasRef.current) {
        setCallScreens(next === 'focus' ? 'one' : 'all');
        return;
      }
      setModeState(next);
      saveRoomMode(next);
      if (next === 'grid' || next === 'fit') {
        setAllMode(next);
        saveRoomAllMode(next);
      }
      // D8: picking a layout leaves None, as clicking Grid left Hide videos.
      updateVis((s) => revealStream(s, null));
    },
    [updateVis, setCallScreens],
  );

  const attachments: RoomAttachment[] = snapshot?.attachments ?? NO_ATTACHMENTS;
  // Every stream with its room number, and the ones on the stage (D4, D7).
  const numbered = useMemo(() => numberStreams(attachments), [attachments]);
  const roomIds = useMemo(() => new Set(attachments.map((a) => a.broadcastId)), [attachments]);
  const shown = useMemo(() => shownStreams(numbered, vis), [numbered, vis]);
  streamsShownRef.current = shown.length;
  const shownIds = useMemo(() => new Set(shown.map((s) => s.attachment.broadcastId)), [shown]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  // D9: focus skips hidden streams.
  const focused =
    shown.find((s) => s.attachment.broadcastId === focusedId)?.attachment ?? shown[0]?.attachment ?? null;
  // ...and moves for good when the user hides the focused stream, so showing
  // it again doesn't pull focus (and audio) back from the stream being
  // watched. Only a hidden one: a stream that left the room keeps its claim,
  // and focus returns when it is attached again. Adjusted during render, like
  // the fit result below.
  if (focusedId !== null && focused !== null && roomIds.has(focusedId) && !shownIds.has(focusedId)) {
    setFocusedId(focused.broadcastId);
  }
  // Every visibility change the user makes first pins focus nobody chose (the
  // first stream shown), so it can't move when a stream ahead of it comes and
  // goes. A chosen one is left alone: if it has left the room, its claim
  // stands.
  const changeVis = (change: (s: VisState) => VisState) => {
    if (focusedId === null && focused !== null) setFocusedId(focused.broadcastId);
    updateVis(change);
  };
  const focus = useCallback(
    (id: string) => {
      setFocusedId(id);
      setMode('focus');
      updateVis((s) => revealStream(s, id));
    },
    [setMode, updateVis],
  );
  // D7: a number is the stream's place in the room, hidden or not. The
  // plain key shows and focuses it; with Shift it hides or shows it.
  const focusIndex = useCallback(
    (i: number) => {
      const a = attachments[i];
      if (a) focus(a.broadcastId);
    },
    [attachments, focus],
  );
  const toggleIndex = (i: number) => {
    const a = attachments[i];
    if (a) changeVis((s) => toggleStreamByKey(s, a.broadcastId, roomIds));
  };
  useHotkey({ key: '1' }, () => focusIndex(0));
  useHotkey({ key: '2' }, () => focusIndex(1));
  useHotkey({ key: '3' }, () => focusIndex(2));
  useHotkey({ key: '4' }, () => focusIndex(3));
  useHotkey({ key: '1', shift: true }, () => toggleIndex(0));
  useHotkey({ key: '2', shift: true }, () => toggleIndex(1));
  useHotkey({ key: '3', shift: true }, () => toggleIndex(2));
  useHotkey({ key: '4', shift: true }, () => toggleIndex(3));
  useHotkey({ key: '0' }, () => setMode(allMode));

  // Presets per tile: the focused / grid tiles on the user's choice, the
  // small tiles as cheap as they can be without a re-dial. Delivery and parity
  // are negotiated at subscribe time, so a tile changing size keeps them; only
  // what changes live (pacing, interpolation) takes the cheapest setting.
  const [preset, setPresetState] = useState<PresetId>(loadRoomPreset);
  const setPreset = useCallback((id: PresetId) => {
    setPresetState(id);
    saveRoomPreset(id);
  }, []);
  const mainConfig = useMemo(() => presetConfig(preset), [preset]);
  const smallConfig = useMemo(() => {
    const cheapest = presetConfig('lowest');
    return { ...mainConfig, playout: cheapest.playout, interpolation: false };
  }, [mainConfig]);

  // A control-session reconnect keeps the stage: media sessions are independent of it.
  const tilesShown = (joined || status === 'reconnecting') && shown.length > 0;

  // R89 (docs/93 §5.5): the call. Only a room with cameras has one (OD16):
  // everywhere else `capable` is false, nobody is on the stage, and the room
  // is today's room. It follows every RoomState, so the camera UI appears and
  // goes when a static room's setting changes (D25).
  const capable = (joined || status === 'reconnecting') && roomHasCameras(snapshot);
  camerasRef.current = capable;
  // Grid and Fit fell back to Focus on every phone, a v1 allowance (docs/44)
  // that was never measured: a portrait phone stacks streams well
  // (gridShape). The camera room's phone call keeps Focus; its two pages are
  // built on it (docs/93 CM6).
  // R91 (docs/95 D8): in a room with cameras the stage arranges itself. One
  // screen shown is Focus, whatever was chosen; two or more are the stored
  // choice, all of them (today's Fit) or one big (Focus). With none shown
  // the mode lays out nothing (the people are tiles, stagePeople.ts).
  const effectiveMode: RoomMode = !capable
    ? mode
    : narrow || shown.length < 2 || callScreens === 'one'
      ? 'focus'
      : 'fit';
  const attachmentIds = useMemo(() => attachments.map((a) => a.broadcastId), [attachments]);
  const shownIdList = useMemo(() => shown.map((s) => s.attachment.broadcastId), [shown]);
  const call = useCallStage({
    capable,
    snapshot,
    roomKey: picksKey,
    attachmentIds,
    shownIds: shownIdList,
    focusedId: focused?.broadcastId ?? null,
    mode: effectiveMode,
  });
  // The face whose menu is open, by who it is: it closes when they leave.
  const [faceMenu, setFaceMenu] = useState<{ key: string; x: number; y: number } | null>(null);
  const openFaceMenu = useCallback((person: StagePerson, x: number, y: number) => {
    setFaceMenu({ key: person.key, x, y });
  }, []);
  const closeFaceMenu = useCallback(() => setFaceMenu(null), []);
  const faceMenuPerson = faceMenu ? (call.people.find((p) => p.key === faceMenu.key) ?? null) : null;
  // R91 CL13 as revised (docs/95 OD17, D8): with several screens all shown,
  // Fit has the whole stage and the people who are not sharing are circles
  // where the screens leave room (stage/screenFaces.ts).
  const facesBeside = capable && !narrow && call.layout === 'all' && call.placement.column.length > 0;
  const rootSize = useElementSize(rootRef, capable);
  // D27: Focus's bubbles grow a little with the window, and so do the ones
  // beside several screens; the column that waits beside an empty stage
  // keeps the base size. One size either way, whoever speaks (docs/95 D9).
  const bubblePx = call.layout === 'focus' || call.layout === 'all' ? focusBubbleSize(rootSize.height) : BUBBLE_PX;
  // docs/95 D9: everyone else on the stage. You are the corner circle.
  const othersOnStage = call.people.some((p) => !p.you);
  // Dragging the thumbnails to the left puts the faces on the right.
  // docs/95 D9: your own circle, whenever the room is a call and you are in
  // it. As the stage knows you (in voice, or with the camera on), else as
  // the room does: your initial, no camera, no voice.
  const selfPerson: StagePerson | null = !capable
    ? null
    : (call.people.find((p) => p.you) ??
      (you
        ? {
            key: `p${you.id}`,
            participantId: you.id,
            name: you.nickname || 'Guest',
            you: true,
            mumble: false,
            camera: false,
            voice: null,
            streamIds: [],
          }
        : null));
  const thumbDrag = useEdgeDrag({
    enabled: capable && !narrow && call.layout === 'focus',
    cssVar: '--thumbs-dx',
    match: (t) => t.closest('[data-variant="small"]') !== null,
    onDrop: (half) => call.setSide(half === 'left' ? 'right' : 'left'),
  });

  // R83 Fit (docs/87): each stream's shape by broadcast ID, from its decoded
  // frames (D7). Kept here, not in the tile, so a tile's retry (a remount) or
  // a mode switch never forgets it; a move under the deadband is ignored.
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [shapes, setShapes] = useState<Record<string, number>>({});
  const onAspect = useCallback((id: string, width: number, height: number) => {
    const next = clampAspect(width / height);
    setShapes((prev) => (aspectChanged(prev[id], next) ? { ...prev, [id]: next } : prev));
  }, []);

  // CM6 (OD23): at phone width the call is two pages, the stream and the
  // people, with a swipe between them. Only the page that is showing draws
  // its faces.
  const phone = capable && narrow;
  // R91 CL13 (docs/95 §5.5; canvas board S3): several screens on a phone held
  // upright are one page instead: one screen at a time under the header, at
  // its own shape, tabs to switch, and the faces below it down to the bar
  // (4.25rem up, 56 px tall). A swipe on the screen goes to the next one.
  const phoneScreens =
    phone && shown.length >= 2 && rootSize.height > rootSize.width
      ? phoneScreensLayout(
          rootSize.width,
          rootSize.height,
          (focused && shapes[focused.broadcastId]) || DEFAULT_ASPECT,
          3.5 * rootFontPx(),
          4.25 * rootFontPx() + 56 + PHONE_SCREENS_GAP_PX,
        )
      : null;
  const phoneCall = usePhoneCall({
    phone,
    call,
    hasStreams: attachments.length > 0,
    heightPx: rootSize.height,
    screensFacesPx: phoneScreens ? phoneScreens.facesHeight : null,
  });
  const pageSwipe = usePageSwipe(
    phoneCall.twoPages || phoneScreens !== null,
    (to) => {
      if (phoneScreens === null) return phoneCall.setPage(to);
      const next = stepScreen(shownIdList, focused?.broadcastId ?? null, to === 'people' ? 1 : -1);
      if (next !== null) setFocusedId(next);
    },
    phoneScreens !== null ? '[data-testid="room-tile"]' : undefined,
  );
  // docs/95 OD18: your own preview goes to your own screen, and you are on
  // the stage once. That is where your screen is a tile of its own: among
  // all screens (not docked), and a phone's one screen under the header.
  // Everywhere else — your screen fills the window, is a thumbnail, is not
  // shown, or the faces are docked — it is the corner circle.
  // OD19: that includes your screen when it is the big one. On a phone it is
  // the screen that shows, while the page that shows it is up.
  const selfStreamId = !selfPerson
    ? null
    : !phone
      ? call.selfStream
      : (phoneScreens || phoneCall.page === 'stream') && focused && call.yourStreams.includes(focused.broadcastId)
        ? focused.broadcastId
        : null;
  const faceOn = (broadcastId: string, thumbnail: boolean): ReactNode => {
    if (selfPerson && selfStreamId === broadcastId && !thumbnail) {
      return tileFace(call, broadcastId, false, openFaceMenu, {
        sizePx: phone ? PHONE_BUBBLE_PX : undefined,
        self: { person: selfPerson, micOff: hasVoice && !micLive },
      });
    }
    return !phone
      ? tileFace(call, broadcastId, thumbnail, openFaceMenu)
      : phoneCall.page === 'stream'
        ? tileFace(call, broadcastId, thumbnail, openFaceMenu, { sizePx: thumbnail ? PHONE_THUMB_FACE_PX : PHONE_BUBBLE_PX, plays: phoneCall.plays })
        : undefined;
  };
  // A broadcaster's None is "preview only": their own screen full bleed, no
  // /subscribe to anyone (the bandwidth saver), the control session kept.
  // Same persisted None as a viewer's (docs/90 D2).
  const previewOnly = visibility === 'none' && own?.preview != null && (joined || status === 'reconnecting');
  const audioOutput = useMemo(() => (tilesShown ? (mixerRef.current?.output() ?? null) : null), [tilesShown]);
  const [masterMuted, setMasterMuted] = useState(loadRoomMasterMuted);
  const [masterVolume, setMasterVolume] = useState(loadRoomMasterVolume);
  const setMaster = useCallback((v: number) => {
    setMasterVolume(v);
    mixerRef.current?.setMasterVolume(v);
    saveRoomMasterVolume(v);
  }, []);
  const muteMaster = useCallback((m: boolean) => {
    setMasterMuted(m);
    mixerRef.current?.setMasterMuted(m);
    saveRoomMasterMuted(m);
  }, []);
  const [masterOpen, setMasterOpen] = useState(false);
  // The shared context is gesture-gated once for every tile; the mixer's
  // state is not reactive, so it is sampled while tiles are shown.
  // A call's voice plays through the same context, and since R91 it is
  // joined without a click (docs/95 D6): a person who opened a link and has
  // not touched the page yet hears nothing until they do, so the same prompt
  // covers voice there.
  const callVoiceLive = useVoiceStore((s) => inVoice(s.phase)) && capable;
  const soundLive = tilesShown || callVoiceLive;
  const [needsGesture, setNeedsGesture] = useState(false);
  useEffect(() => {
    if (!soundLive) {
      setNeedsGesture(false);
      return;
    }
    const tick = () => setNeedsGesture(mixerRef.current?.needsGesture ?? false);
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [soundLive]);
  // In a call the first click or key anywhere is that gesture: the prompt
  // says to tap, and a tap on anything else (Unmute, a face) must not leave
  // the call silent.
  const gestureForVoice = needsGesture && callVoiceLive;
  useEffect(() => {
    if (!gestureForVoice) return;
    const resume = () => {
      void mixerRef.current?.resume().then(() => setNeedsGesture(mixerRef.current?.needsGesture ?? false));
    };
    window.addEventListener('click', resume, true);
    window.addEventListener('keydown', resume, true);
    return () => {
      window.removeEventListener('click', resume, true);
      window.removeEventListener('keydown', resume, true);
    };
  }, [gestureForVoice]);

  // The people-and-chat panel: open from the header, and it STAYS open until
  // closed — it is not chrome, it is a thing the participant asked to look
  // at, so it does not fade with the overlays. A bottom sheet on a phone (CSS).
  // P4 (docs/82): in a room with voice the panel holds it too — the voice
  // section at its top, the people in voice on their rows. The header's
  // Voice button, the invite chip, the dock and the call bar open it.
  // Closing it never leaves voice.
  const [panelOpen, setPanelOpen] = useState(false);
  const [hintSeen, setHintSeen] = useState(loadVoiceHintSeen);
  const openVoice = useCallback(() => {
    setPanelOpen(true);
    // Opening voice is what the hint asked for.
    saveVoiceHintSeen();
    setHintSeen(true);
  }, []);
  // Esc closes the panel opened last, as on every screen (F9).
  useEscape(panelOpen, () => setPanelOpen(false));
  // The invite chip's ×: this visit only.
  const [inviteHidden, setInviteHidden] = useState(false);
  const hasVoice = roomHasVoice(snapshot);
  const voicePhase = useVoiceStore((s) => s.phase);
  // Listening in voice with nothing to explain it but the bar's Unmute.
  const voiceListening = useVoiceStore((s) => inVoice(s.phase) && s.listenOnly && s.micFailure === null);
  const voicePrivate = useRoomStore((s) => s.voicePrivate);
  const voiceRosterLen = useRoomStore((s) => s.voiceRoster?.length ?? null);
  const voiceAvailable = useRoomStore((s) => s.voiceAvailable);
  // The right-hand column (or the phone sheet) is taken: the stage and the
  // overlays give it room.
  const sideOpen = panelOpen;
  // In a room with cameras the panel has no voice section (docs/95 D15), so
  // opening it is not "opening voice" and leaves the voice hint alone.
  const togglePanel = () => (panelOpen ? setPanelOpen(false) : hasVoice && !capable ? openVoice() : setPanelOpen(true));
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
  // The microphone is open in voice: it has settings to show.
  const micSettingsOffered = useVoiceStore((s) => inVoice(s.phase) && !s.listenOnly) && hasVoice;
  // Your own circle's microphone mark (docs/95 D9): off while muted,
  // listening, or not connected. A room with no voice has no mark.
  const micLive = useVoiceStore((s) => s.phase === 'connected' && !s.listenOnly && !micOff(s));
  // The one-time hint: a voice room where nobody is in voice yet (with
  // someone there, the invite chip says it instead). It fades with the
  // header rather than holding the chrome over the video (review round 1).
  const showVoiceHint =
    hasVoice && joined && !hintSeen && !panelOpen && voicePhase === 'idle' && voiceAvailable && voiceRosterLen === 0;
  const dismissVoiceHint = useCallback(() => {
    saveVoiceHintSeen();
    setHintSeen(true);
  }, []);
  // End room's confirm (RoomPanel). Closing the panel drops it, so it never
  // greets a later open.
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  useEffect(() => {
    if (!panelOpen) setConfirmingEnd(false);
  }, [panelOpen]);

  // `tile`: the remote tile the menu was opened on, which adds its Stats.
  const [menu, setMenu] = useState<{ x: number; y: number; tile?: string } | null>(null);
  // The one tile whose stats panel is open, by broadcast ID.
  const [statsTile, setStatsTile] = useState<string | null>(null);
  useEscape(statsTile != null, () => setStatsTile(null));
  const openTileMenu = useCallback((tile: string, x: number, y: number) => setMenu({ x, y, tile }), []);
  const closeStats = useCallback(() => setStatsTile(null), []);
  // A detached tile's panel closes for good, so its stats never reappear
  // on their own when the same broadcast is attached again; so does a hidden
  // one's (docs/90 D13). Adjusted during render, like the fit result below.
  if (statsTile !== null && !shownIds.has(statsTile)) setStatsTile(null);
  const [presetMenu, setPresetMenu] = useState<{ x: number; y: number } | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const presetButtonRef = useRef<HTMLButtonElement | null>(null);

  // `note` is an optional second, quieter line (the copied-link note).
  const [toast, setToast] = useState<{ text: string; note?: string } | null>(null);
  // The room chip's "Copied" flash, like the stream code chip's.
  const [linkCopied, setLinkCopied] = useState(false);
  const linkCopiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (linkCopiedTimer.current !== null) clearTimeout(linkCopiedTimer.current);
  }, []);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((text: string, note?: string) => {
    setToast({ text, note });
    if (toastTimer.current !== null) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);
  useEffect(() => () => {
    if (toastTimer.current !== null) clearTimeout(toastTimer.current);
  }, []);

  const obsRemoval = obs.onRemoval;
  // Every relay state has a visible form: removals and
  // rejections are toasts, the rest are cards and pills below.
  // Except our own stream removed by the creator: that is a card (below),
  // because it leaves a broadcaster in a room their stream is no longer in.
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
  shareToastRef.current = showToast;
  callNoticeRef.current = showToast;
  useEffect(() => {
    if (!lastRejection) return;
    // R99 (docs/102 D5): the gateway said live a moment before the relay
    // knew the broadcast; the Attach goes again in a second.
    if (lastRejection.command === ROOM_COMMAND_ATTACH && ownIsObs && obsAttachRejected(lastRejection.reason)) {
      clearRejection();
      return;
    }
    showToast(rejectionToast(lastRejection.command, lastRejection.reason, lastRejection.message));
    clearRejection();
  }, [lastRejection, clearRejection, showToast, ownIsObs, obsAttachRejected]);
  // R97: the six admission and desktop-share commands' refusals. Gone is
  // quiet (someone answered first); a ShareHandoff refusal opens the desktop
  // app without a ticket; the rest are the room's toast.
  askRejectRef.current = (command, reason, message) => {
    if (admission.onRejected(command, reason)) return;
    if (desktopRejectRef.current?.(command)) return;
    showToast(rejectionToast(command, reason, message));
  };

  // The one picture on the stage decides a phone's fullscreen orientation
  // (review round 1 on #924): Focus's stream, or a lone stream; a stage of
  // several keeps the phone as it is held.
  const stageAspect = (() => {
    const one = effectiveMode === 'focus' ? focused : shown.length === 1 ? shown[0].attachment : null;
    return one ? (shapes[one.broadcastId] ?? null) : null;
  })();
  const { isFullscreen, tier, toggle: toggleFullscreen } = useFullscreen(rootRef, null, {
    orientation: () => (stageAspect === null ? null : stageAspect >= 1 ? 'landscape' : 'portrait'),
  });
  useHotkey({ key: 'f' }, () => toggleFullscreen());
  useWakeLock(tilesShown || previewOnly);

  // The creator guard keeps a help left open by a creator who lost the
  // flag (a reconnect without the token) from pinning the chrome forever.
  const anyOverlayOpen =
    !!menu ||
    !!presetMenu ||
    !!faceMenuPerson ||
    visOpen ||
    masterOpen ||
    editingNick ||
    // docs/95 OD7: the call bar fades with the chrome, so what is open from
    // it or drawn above it (a popover, the share menu, a toast, a note, the
    // listening line) holds the chrome as any open overlay does.
    (capable && barBusy) ||
    (creatorHelpOpen && isRoomCreator(snapshot));
  const stageLive = tilesShown || previewOnly;
  const chromeVisible = useAutoHide(CONTROL_IDLE_MS, stageLive && !anyOverlayOpen, { tapToHide: touch });
  // Mobile review F2: a double tap on the stage toggles fullscreen.
  const stageTaps = useStageGestures({ onDoubleTap: () => toggleFullscreen(), stageRef: rootRef, zoomable: false });
  const showChrome = chromeVisible || !stageLive || anyOverlayOpen;

  const roomKey = snapshot && snapshot.key.length > 0 ? bytesToHex(snapshot.key) : null;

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
  useEffect(() => {
    if (status === 'ended' && endRequested) leave();
  }, [status, endRequested, leave]);

  const copyLink = useCallback(() => {
    if (code === '') return;
    void navigator.clipboard?.writeText(buildRoomLink(code)).then(() => {
      showToast(LINK_COPIED_TOAST.text, LINK_COPIED_TOAST.note);
      setLinkCopied(true);
      if (linkCopiedTimer.current !== null) clearTimeout(linkCopiedTimer.current);
      linkCopiedTimer.current = setTimeout(() => setLinkCopied(false), 1800);
    });
  }, [code, showToast]);
  // Mobile review F9: on a phone the code chip opens the share sheet.
  const [canShare] = useState(canShareLinks);
  const shareable = touch && canShare;
  const shareLink = useCallback(() => {
    if (code === '') return;
    shareLinkOrCopy({ url: buildRoomLink(code), text: `Join room ${code} on gawk` }, copyLink);
  }, [code, copyLink]);
  const copyCode = useCallback(() => {
    if (code === '') return;
    void navigator.clipboard?.writeText(code).then(() => showToast('Room code copied'));
  }, [code, showToast]);

  const submitNickname = useCallback(
    (n: string) => {
      saveNickname(n);
      setNicknameState(n);
      setGuest(false);
      setEditingNick(false);
      // Before the first state this updates the pending hello instead.
      commands.setNickname(n);
    },
    [commands],
  );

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
  const desktopLinkWith = (share: string | null) =>
    buildDesktopBroadcastLink({
      room: code,
      nick: guest || nickname === null ? null : sanitizeNickname(nickname) || null,
      relay: nonDefaultRelayOrigin(),
      share,
    });
  const desktopHref = () => desktopLinkWith(null);
  const hopToBroadcaster = (handoff?: 'opening' | 'auto') => {
    if (code !== '') {
      const nick = guest ? null : nickname;
      stashRoomReturn(
        handoff === undefined
          ? { code, nickname: nick, source: 'room' }
          : { code, nickname: nick, source: 'room', handoff },
      );
    }
    onStartStreaming?.();
  };
  const startStreaming = () => {
    if (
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
    hopToBroadcaster();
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
  shareHandoffRef.current = desktop.onShareHandoff;
  companionIdRef.current = desktop.companionId;
  desktopStopRef.current = desktop.stopCompanion;
  desktopRejectRef.current = desktop.onRejected;
  desktopRemovalRef.current = desktop.onRemoval;
  const companionId = desktop.companionId;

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
  obsStoppedRef.current = () => showToast(obsStoppedToast(capable));
  obsLeftRef.current = () => showToast(obsLeftToast(capable, obsCode).text, obsLeftToast(capable, obsCode).note);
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

  const creator = isRoomCreator(snapshot);
  const dynamic = isDynamicRoom(snapshot);
  // R97 (docs/100 D13): removed by a keeper, on the store's own change. The
  // host takes over (its card offers Ask to join); without one, this view
  // shows the card itself.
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
  // D15: what the relay made of the creator's "Ask before people join", for
  // the invite card. Trusted only once confirmed: a relay that does not know
  // the setting ignores `ask=1` and mints an open call.
  const askRequested = target.kind === 'call' && target.ask === true;
  // Once the relay has said the call asks, a later "off" is its creator's
  // setting, not an older relay: the unsupported line is D15's answer at
  // mint only (review of #965 round 1).
  const [askConfirmed, setAskConfirmed] = useState(false);
  if (admission.on && !askConfirmed) setAskConfirmed(true);
  const inviteAskLine = admission.on
    ? INVITE_ASK_ON
    : askRequested && !askConfirmed && snapshot !== null && (!roomUnderstandsAsk(snapshot) || admission.known)
      ? INVITE_ASK_UNSUPPORTED
      : null;
  // The People button's count of who waits (D16).
  const waitingCount = capable ? admission.knocks.length : 0;
  // R91 (docs/95 §5.4): nobody else is in this call, in the room or in its
  // voice channel.
  const aloneInCall =
    capable && snapshot !== null && snapshot.participants.every((p) => p.id === snapshot.yourId) && call.people.every((p) => p.you);
  // "Start streaming here" needs a page that can start one and nothing of
  // ours already attached — and, in a room without cameras, is not offered
  // to the creator: a tab holding the creator token with no broadcast of its
  // own is a native app's "Open room view" (the web broadcaster's own view
  // has `own`), whose person already streams from the app, and the offer
  // there is a hop to the broadcaster page. A room with cameras is a call
  // (docs/95 D1): its creator is whoever started it, often from this very
  // tab (#/call), and shares a screen from the call bar as anyone does.
  const canStartStreaming = onStartStreaming != null && !own && (!creator || capable);
  // In a room with cameras, every "start streaming" shares from here
  // instead of hopping to the broadcaster page, which would end the call.
  // The automatic desktop handoff is not offered on this path.
  const shareHere = capable && hostedOwn === null && onStartStreaming != null;
  const sharing = shareHere && share.phase !== 'idle';
  const startHere = shareHere
    ? () => {
        if (obsArmedNow) takeObsOut();
        share.start();
      }
    : startStreaming;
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
  const creatorBadge = creator ? <CreatorBadge open={creatorHelpOpen} onOpenChange={setCreatorHelpOpen} /> : null;
  // The header's two totals: broadcasts on the stage, and the people in the
  // room who are not streaming. Per-POV viewer counts stay in the panel.
  const streaming = attachments.length;
  const watching =
    snapshot?.participants.filter((p) => (p.flags & ROOM_PARTICIPANT_FLAG_STREAMING) === 0).length ?? 0;

  const presetItems: MenuItem[] = PRESETS.map((p) => ({
    label: p.label,
    note: p.sub,
    checked: preset === p.id,
    onSelect: () => setPreset(p.id),
  }));
  const menuTile = menu?.tile;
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
  const menuItems: MenuItem[] = [
    ...(!menuTile && statsTarget !== null
      ? [{ label: statsTile !== null ? 'Hide stats' : 'Stats', onSelect: toggleStats }]
      : []),
    ...(menuTile
      ? [
          {
            label: statsTile === menuTile ? 'Hide stats' : 'Stats',
            onSelect: () => setStatsTile((t) => (t === menuTile ? null : menuTile)),
          },
        ]
      : []),
    // F16 (UX audit): a phone's footer has no width for the quality pill,
    // so ⋮ opens the same preset menu there, as on the viewer.
    ...(compact ? [{ label: 'Quality…', note: presetLabel(preset), onSelect: openPresetFromMenu }] : []),
    { label: 'Copy link', onSelect: copyLink },
    ...(dynamic ? [{ label: 'Copy room code', onSelect: copyCode }] : []),
    { label: 'Change name…', onSelect: () => setEditingNick(true) },
    { label: isFullscreen ? 'Exit fullscreen' : 'Fullscreen', onSelect: () => toggleFullscreen() },
    // Never ends at once: opens the panel on its confirm (RoomPanel).
    ...(creator && dynamic
      ? [
          {
            label: 'End room…',
            onSelect: () => {
              setPanelOpen(true);
              setConfirmingEnd(true);
            },
          },
        ]
      : []),
    {
      label: 'Terms of use',
      onSelect: () => window.open(`${window.location.origin}${window.location.pathname}#/terms`, '_blank', 'noopener'),
    },
    // A phone's call bar has no room for the microphone's caret (docs/95
    // D15: the panel no longer holds those settings either).
    ...(capable && narrow && micSettingsOffered
      ? [{ label: MIC_SETTINGS_MENU_LABEL, onSelect: () => setBarPopover('mic') }]
      : []),
    // The footer's own exit sits right under a touch phone's sheet (F7).
    ...(menuSheet ? [] : [{ label: LEAVE_LABEL, onSelect: leaveRoom }]),
  ];

  // The secret answers the gated-out state. Setting it re-dials, which is
  // how a grant reaches the relay at all.
  const submitAttachSecret = useCallback((secret: string) => {
    setSecretPromptOpen(false);
    setAttachSecret(secret);
    setDialNonce((n) => n + 1);
  }, []);
  // Kept for this tab (grantHandoff.ts), like the one a room link carries, so
  // a reload rejoins with it — but only once the relay has granted ATTACH_OK
  // on it. Stashing a typo would make every reload fail the same way with no
  // field in sight to correct it.
  useEffect(() => {
    if (attachSecret === null || !attachOk || code === '') return;
    stashGrant(code, { kind: 'attach', secret: attachSecret });
  }, [attachSecret, attachOk, code]);

  // Detaching the own broadcast: the command goes out here (the session is
  // this screen's), the owner then drops its `own` so no re-attach follows.
  const detachOwn = useCallback(() => {
    if (!own) return;
    commands.detach(own.broadcastId);
    own.onDetach();
  }, [own, commands]);
  const ownControls =
    own && own.controls ? (
      <>
        <span className={styles.ownBarLabel}>You</span>
        {own.controls}
        <IconButton label="Detach from room" onClick={detachOwn}>
          <CloseIcon />
        </IconButton>
      </>
    ) : null;

  // The stage: one flat list keyed by broadcast ID so a mode switch moves
  // tiles instead of remounting their media sessions. Only the shown streams
  // have tiles, so a hidden one has no media session (docs/90 D3).
  const fitOn = effectiveMode === 'fit' && tilesShown;
  const gridOn = effectiveMode === 'grid' && tilesShown;
  // The call bar needs the stage's width too (callBarLifted), and Grid its
  // shape: a portrait stage stacks the streams (gridShape).
  const stageSize = useElementSize(stageRef, fitOn || gridOn || capable);
  const { cols, rows } = gridShape(shown.length, stageSize.width, stageSize.height);
  // R91 (docs/95 D8): with two or more screens on the stage the footer holds
  // the two-way screens switch. The bar is centred on the footer, which is
  // as wide as the stage.
  const screensSwitch = capable && !phone && shown.length >= 2;
  const barLifted = capable && !narrow && callBarLifted(stageSize.width, screensSwitch);
  // The band the faces stay clear of at the bottom: the footer, or the
  // lifted bar's top.
  const bottomBandPx = barLifted ? LIFTED_CHROME_BOTTOM.rem * rootFontPx() + LIFTED_CHROME_BOTTOM.px : COLUMN_BOTTOM_PX;
  // The stack above the bar (a toast, the listening line) is centred on the
  // stage. Where it reaches your circle's corner, a phone or a narrow stage,
  // the circle steps above it instead of standing under it.
  const stackReachesSelf =
    aboveBox !== null &&
    aboveBox.height > 0 &&
    (phone || (stageSize.width > 0 && (stageSize.width + aboveBox.width) / 2 + 8 > stageSize.width - SELF_SIDE_PX - selfFaceSize(false)));
  const selfLiftPx = stackReachesSelf && aboveBox ? Math.ceil(aboveBox.height) + 8 : 0;
  const selfBottomPx = bottomBandPx + SELF_CHIP_CLEAR_PX;

  // Where the footer row's voice slot sits: centred, between the groups, or
  // on its own row above (voiceFooterFit, measured here).
  const footerRef = useRef<HTMLDivElement | null>(null);
  const footerLeftRef = useRef<HTMLDivElement | null>(null);
  const footerRightRef = useRef<HTMLDivElement | null>(null);
  const footerVoiceRef = useRef<HTMLDivElement | null>(null);
  const [voiceFit, setVoiceFit] = useState<VoiceFooterFit>('centre');
  const voiceStacked = voiceFit === 'stacked';
  const voiceSlotShown = chromeReady && !narrow && !capable && hasVoice && snapshot != null;
  useLayoutEffect(() => {
    const footer = footerRef.current;
    const left = footerLeftRef.current;
    const right = footerRightRef.current;
    const slot = footerVoiceRef.current;
    if (!voiceSlotShown || !footer || !left || !right || !slot) return;
    const check = () => {
      const cs = getComputedStyle(footer);
      const gap = parseFloat(cs.columnGap) || 0;
      const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const voiceW = slot.scrollWidth;
      setVoiceFit(
        voiceFooterFit({
          left: left.scrollWidth,
          right: right.scrollWidth,
          voice: voiceW,
          room: footer.clientWidth - pad - 2 * gap - voiceW,
        }),
      );
    };
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(check);
    for (const el of [footer, left, right, slot]) ro.observe(el);
    // The slot's own box is out of flow while stacked: watch its children too.
    const mo = new MutationObserver(check);
    mo.observe(slot, { childList: true, subtree: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [voiceSlotShown]);
  const aspects = shown.map(({ attachment: a }) => shapes[a.broadcastId] ?? DEFAULT_ASPECT);
  const aspectsKey = aspects.join(',');
  // D5 needs the previous result: kept in state and recomputed during render
  // when its inputs change (React's "information from previous renders").
  const fitKey = fitOn ? `${aspectsKey}|${stageSize.width}|${stageSize.height}` : '';
  const [fitState, setFitState] = useState<{ key: string; result: FitResult | null }>({ key: '', result: null });
  let fit = fitState.result;
  if (fitState.key !== fitKey) {
    fit = fitOn ? fitLayout(aspects, stageSize.width, stageSize.height, { previous: fitState.result }) : null;
    setFitState({ key: fitKey, result: fit });
  }
  // CL13 (docs/95 OD17): where the circles of the people who are not sharing
  // stand beside the screens Fit placed: in a band the screens leave free,
  // else over the video on the Focus column's edge, off the screens' labels
  // and their sharers' own faces. It follows neither the toast's lift, the
  // speaker nor the chrome: nothing moves.
  const chromeBottomPx = barLifted ? LIFTED_CHROME_BOTTOM.rem * rootFontPx() + LIFTED_CHROME_BOTTOM.px : 4 * rootFontPx();
  const facesPlan =
    facesBeside && fit
      ? screenFacesPlan({
          width: stageSize.width,
          height: stageSize.height,
          screens: fit.rects,
          bubble: bubblePx,
          gap: COLUMN_GAP_PX,
          topBand: COLUMN_TOP_PX,
          bottomBand: bottomBandPx,
          side: call.side,
          // The corner is free while your preview is on your own screen.
          self: selfPerson && selfStreamId === null
            ? {
                x: stageSize.width - SELF_SIDE_PX - selfFaceSize(false),
                y: stageSize.height - selfBottomPx - selfFaceSize(false),
                w: selfFaceSize(false),
                h: selfFaceSize(false) + SELF_CHIP_CLEAR_PX,
              }
            : null,
          sharers: fit.rects.flatMap((r, i) =>
            call.placement.onStream.has(shown[i]?.attachment.broadcastId ?? '') || shown[i]?.attachment.broadcastId === selfStreamId
              ? [sharerFaceBox(r, tileFacePx(r.w, r.h), { topBand: COLUMN_TOP_PX })]
              : [],
          ),
          labels: fit.rects.map((r) => labelBox(r, COLUMN_TOP_PX)),
          people: call.placement.column.length,
        })
      : null;
  // OD19: the big screen's own sharer's face (yours included), in the top
  // right of its picture: no dragged circle is placed on it.
  const bigPicture =
    capable && !narrow && call.layout === 'focus' && focused && stageSize.width > 0
      ? pictureRect({ x: 0, y: 0, w: stageSize.width, h: stageSize.height }, shapes[focused.broadcastId] ?? DEFAULT_ASPECT)
      : null;
  const bigFace =
    bigPicture && focused && (call.placement.onStream.has(focused.broadcastId) || selfStreamId === focused.broadcastId)
      ? sharerFaceBox(bigPicture, tileFacePx(bigPicture.w, bigPicture.h), {
          topBand: COLUMN_TOP_PX,
          right: shown.length > 1 && call.side === 'left' ? stageSize.width - rootFontPx() - THUMB_WIDTH_PX - 12 : undefined,
          drop: call.side === 'right',
        })
      : null;
  const fitEdges = (i: number): TileEdges | undefined => {
    const r = fit?.rects[i];
    if (!r) return undefined;
    // docs/87 D10: the chrome bands (--chrome-top 4.5rem, --chrome-bottom
    // 4rem) and the label's own inset (0.6rem), in px at the root font size.
    const rem = rootFontPx();
    const topBand = 4.5 * rem;
    // …and with the call bar lifted onto the band above the footer, the
    // bottom band reaches the bar's top.
    const bottomBand = chromeBottomPx;
    const inset = 0.6 * rem;
    const below = stageSize.height - (r.y + r.h);
    return {
      top: r.y < topBand,
      bottom: below < bottomBand,
      topOffset: Math.max(inset, topBand - r.y),
      bottomOffset: Math.max(inset, bottomBand - below),
    };
  };
  let strip = 0;
  const tiles =
    !tilesShown
      ? null
      : shown.map(({ attachment: a, index }, i) => {
          const isFocused = effectiveMode === 'focus' && focused?.broadcastId === a.broadcastId;
          // CL13: a phone's screens page shows one screen at a time; the
          // others are a tab away and hold no media session meanwhile.
          if (phoneScreens && !isFocused) return null;
          const variant = effectiveMode === 'grid' || effectiveMode === 'fit' ? 'grid' : isFocused ? 'focus' : 'small';
          const stripIndex = variant === 'small' ? strip++ : undefined;
          // Which stage edges this grid tile touches: its label (top) and
          // controls (bottom) step inside the header / footer bands there,
          // so the video stays edge to edge and nothing sits under the
          // room's own chrome.
          const edges =
            effectiveMode === 'fit'
              ? fitEdges(i)
              : variant === 'grid'
                ? { top: Math.floor(i / cols) === 0, bottom: Math.floor(i / cols) === rows - 1 }
                : undefined;
          const box = effectiveMode === 'fit' ? fit?.rects[i] : phoneScreens ? phoneScreens.screen : undefined;
          if (own && own.preview && a.broadcastId === own.broadcastId) {
            return (
              <OwnPreviewTile
                key={a.broadcastId}
                attachment={a}
                index={index}
                stripIndex={stripIndex}
                variant={variant}
                edges={edges}
                box={box}
                preview={own.preview}
                ownControls={ownControls}
                showChrome={showChrome}
                onFocus={focus}
                onAspect={onAspect}
                face={faceOn(a.broadcastId, variant === 'small')}
                speaking={call.streamSpeaking(a.broadcastId)}
                focusOnClick={capable}
              />
            );
          }
          return (
            <RoomTile
              key={a.broadcastId}
              attachment={a}
              index={index}
              stripIndex={stripIndex}
              variant={variant}
              edges={edges}
              config={variant === 'small' ? smallConfig : mainConfig}
              audioOutput={audioOutput}
              suppressed={effectiveMode === 'focus' && !isFocused}
              own={own?.broadcastId === a.broadcastId}
              ownControls={ownControls}
              showChrome={showChrome}
              roomKey={roomKey}
              telemetryAllowed={telemetryAllowed}
              onFocus={focus}
              box={box}
              onAspect={onAspect}
              statsOpen={statsTile === a.broadcastId}
              statsHost={rootEl}
              onTileMenu={openTileMenu}
              onCloseStats={closeStats}
              face={faceOn(a.broadcastId, variant === 'small')}
              speaking={call.streamSpeaking(a.broadcastId)}
              focusOnClick={capable}
            />
          );
        });

  // Preview only (broadcaster): the own tile alone, full bleed, in place of
  // the hidden card. The attachment is what the roster says about us, or a
  // stand-in while the relay has not listed us yet.
  const ownAttachment =
    own && (attachments.find((a) => a.broadcastId === own.broadcastId) ?? { broadcastId: own.broadcastId, label: ownLabel, live: true, viewerCount: 0 });
  const previewTile =
    previewOnly && own && own.preview && ownAttachment ? (
      <OwnPreviewTile
        key={own.broadcastId}
        attachment={ownAttachment}
        index={Math.max(1, attachments.findIndex((a) => a.broadcastId === own.broadcastId) + 1)}
        variant="focus"
        preview={own.preview}
        ownControls={ownControls}
        showChrome={showChrome}
        onFocus={focus}
      />
    ) : null;

  // The gated-out state takes the empty stage's card; with tiles (or under
  // None, where a card already owns the middle) it is a pill instead, so it
  // never covers video.
  const gatedCardShown = gatedOut && visibility !== 'none' && attachments.length === 0;
  // The two ways back from an empty stage the viewer chose (D10).
  const chooseOpen = () => {
    changeVis((s) => setVisibility(s, 'some', roomIds));
    setMenu(null);
    setPresetMenu(null);
    setVisOpen(true);
  };
  const showBackActions = (
    <>
      <Button variant="secondary" onClick={() => changeVis((s) => setVisibility(s, 'all', roomIds))}>
        All streams
      </Button>
      <Button variant="secondary" onClick={chooseOpen}>
        Choose…
      </Button>
    </>
  );

  // P4 (docs/82): a voice-only room's voice is part of the room, not a bar
  // over it. Not in voice and someone is: the invite chip; in voice: the
  // dock. Both sit in the footer row on a wider screen (a room with cameras
  // has the call bar instead, docs/93 OD16).
  const voiceInvite =
    !capable && hasVoice && snapshot && joined && !inviteHidden && !panelOpen && !inVoice(voicePhase) ? (
      <VoiceInvite
        snapshot={snapshot}
        actions={voice.actions}
        place={narrow ? 'stage' : 'footer'}
        onHide={() => setInviteHidden(true)}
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
        data-stacked={voiceStacked ? 'true' : undefined}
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
        hint={showVoiceHint}
        onHintDone={dismissVoiceHint}
      />
    ) : null;

  // The sizes §5.5 names, for the stylesheet: the Focus thumbnails and the
  // band a column that floats over no stream stands in. A phone keeps its
  // own, smaller strip.
  const callStyle =
    capable && !narrow
      ? ({
          '--strip-w': `${THUMB_WIDTH_PX}px`,
          '--strip-h': `${THUMB_HEIGHT_PX}px`,
          '--gutter-w': `${GUTTER_PX}px`,
          // A lifted call bar covers the band above the footer: the tile
          // chrome on the stage's bottom edge (a streamer's face, their own
          // bar) clears the bar too. It was drawn under it.
          ...(barLifted ? { '--chrome-bottom': `calc(${LIFTED_CHROME_BOTTOM.rem}rem + ${LIFTED_CHROME_BOTTOM.px}px)` } : {}),
        } as CSSProperties)
      : undefined;

  // A call that never started has its own words (docs/95 §5.4); one that
  // started and then failed is a room like any other.
  const failureCard = (kind: RoomFailureKind) =>
    target.kind === 'call' && !everJoined ? callErrorCard(kind, target.publishSecret !== undefined) : errorCard(kind);
  const card = (title: string, body: string, actions?: ReactNode) => (
    <div className={styles.center} data-panel={sideOpen ? 'true' : 'false'}>
      <GlassPanel className={styles.card}>
        <h2 className={styles.cardTitle}>{title}</h2>
        <p className={styles.cardText}>{body}</p>
        {actions && <div className={styles.cardActions}>{actions}</div>}
      </GlassPanel>
    </div>
  );

  const aboveBarCls = capable ? stageStyles.aboveBar : undefined;
  const unmutePrompt =
    needsGesture && soundLive ? (
      <button
        className={[styles.unmutePrompt, aboveBarCls].filter(Boolean).join(' ')}
        onClick={() => {
          void mixerRef.current?.resume().then(() => setNeedsGesture(mixerRef.current?.needsGesture ?? false));
        }}
      >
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
      style={callStyle}
      {...pageSwipe}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      <div
        ref={stageRef}
        className={styles.stage}
        data-mode={effectiveMode}
        // The preview-only stage's CSS keys on None (docs/90 D2).
        data-vis={visibility}
        data-panel={sideOpen ? 'true' : 'false'}
        data-chrome={capable && !showChrome ? 'hidden' : undefined}
        style={{ '--cols': cols } as CSSProperties}
        onPointerDown={(e) => {
          thumbDrag.onPointerDown(e);
          stageTaps.handlers.onPointerDown(e);
        }}
        onPointerMove={(e) => {
          thumbDrag.onPointerMove(e);
          stageTaps.handlers.onPointerMove(e);
        }}
        onPointerUp={(e) => {
          thumbDrag.onPointerUp(e);
          stageTaps.handlers.onPointerUp(e);
        }}
        onPointerCancel={(e) => {
          thumbDrag.onPointerCancel(e);
          stageTaps.handlers.onPointerCancel(e);
        }}
        onClickCapture={thumbDrag.onClickCapture}
      >
        {tiles}
        {previewTile}
      </div>

      {capable && !phone && (
        <StagePeople
          faces={call.placement.column}
          shape={call.layout === 'tiles' ? 'tiles' : 'bubbles'}
          screens={facesBeside ? facesPlan : undefined}
          avoid={bigFace ? [bigFace] : undefined}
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
          hasMenu={(person) => faceMenuHasParts(call.menuParts(person))}
          onMenu={openFaceMenu}
          onMore={() => setPanelOpen(true)}
        />
      )}

      {(status === 'idle' || status === 'connecting') && ready && (
        <div className={styles.center}>
          <GlassPanel className={styles.card}>
            <div className={styles.spinner} aria-hidden="true" />
            <p className={styles.cardText}>{target.kind === 'mint' ? 'Creating the room…' : target.kind === 'call' ? CALL_STARTING : 'Joining the room…'}</p>
          </GlassPanel>
        </div>
      )}
      {status === 'error' &&
        errorKind &&
        card(
          secretRefused ? ATTACH_REFUSED_CARD.title : failureCard(errorKind).title,
          secretRefused ? ATTACH_REFUSED_CARD.body : failureCard(errorKind).body,
          <>
            {secretRefused && (
              <Button variant="secondary" onClick={() => setSecretPromptOpen(true)}>
                Try another secret
              </Button>
            )}
            {/* "Retry" reloads the page, which kills a live broadcast —
                so a participant that brought its own stream never gets it.
                Leaving the room is the non-destructive way out for them. */}
            {!secretRefused && ownId === null && (
              <Button variant="secondary" onClick={() => window.location.reload()}>
                Retry
              </Button>
            )}
            <Button onClick={leave}>{exitLabel}</Button>
          </>,
        )}
      {status === 'ended' &&
        removed &&
        !onRemoved &&
        card(REMOVED_TITLE, removedBody(!dynamic), <Button onClick={leave}>{exitLabel}</Button>)}
      {status === 'ended' &&
        !endRequested &&
        !removed &&
        card(
          endedCard(endReason, hostedId !== null).title,
          endedCard(endReason, hostedId !== null).body,
          <Button onClick={leave}>{exitLabel}</Button>,
        )}
      {ownRemoved &&
        status !== 'ended' &&
        card(OWN_REMOVED_CARD.title, OWN_REMOVED_CARD.body, <Button onClick={leave}>Back to my stream</Button>)}
      {(joined || status === 'reconnecting') &&
        !ownRemoved &&
        visibility === 'none' &&
        !previewOnly &&
        card(HIDDEN_CARD.title, HIDDEN_CARD.body, showBackActions)}
      {(joined || status === 'reconnecting') &&
        !ownRemoved &&
        visibility === 'some' &&
        attachments.length > 0 &&
        shown.length === 0 &&
        card(NONE_CHOSEN_CARD.title, NONE_CHOSEN_CARD.body, showBackActions)}
      {(joined || status === 'reconnecting') &&
        !ownRemoved &&
        visibility !== 'none' &&
        attachments.length === 0 &&
        !gatedOut &&
        // In a call the people are the stage (canvas C3), and Share screen
        // is in the call bar.
        !(capable && othersOnStage) &&
        !aloneInCall &&
        card(
          EMPTY_ROOM_CARD.title,
          EMPTY_ROOM_CARD.body,
          canStartStreaming && !obsArmedNow ? (
            <>
              <Button onClick={startHere}>Start streaming here</Button>
              {desktopAction && (
                <a href={desktopAction.href} className={styles.handoffLink} onClick={desktopAction.onClick}>
                  <ScreenIcon /> …or in the desktop app
                </a>
              )}
              {obsOffered && (
                <a
                  href={obs.pageHref}
                  className={styles.handoffLink}
                  data-testid="obs-start"
                  onClick={(e) => {
                    e.preventDefault();
                    shareFromObs();
                  }}
                >
                  <ObsIcon /> {START_FROM_OBS_LABEL}
                </a>
              )}
            </>
          ) : undefined,
        )}
      {/* R91 (docs/95 §5.4): alone in a call, the card is the way to get
          someone else in. It goes when a second person is in the room. */}
      {aloneInCall && !ownRemoved && visibility !== 'none' && attachments.length === 0 && !gatedOut && (
        <div className={styles.center} data-panel={sideOpen ? 'true' : 'false'}>
          <GlassPanel className={styles.card} data-testid="invite-card">
            <h2 className={styles.cardTitle}>{INVITE_CARD.title}</h2>
            <p className={styles.inviteLink} data-testid="invite-link">
              {buildRoomLink(code)}
            </p>
            <div className={styles.cardActions}>
              <Button onClick={copyLink}>{COPY_LINK_LABEL}</Button>
              {canShare && (
                <Button variant="secondary" onClick={shareLink}>
                  {SHARE_LINK_LABEL}
                </Button>
              )}
            </div>
            {/* CL12: the same link as a QR code, for a phone pointed at this
                screen. Not on a phone, which already holds the link. */}
            {!narrow && (
              <div className={styles.inviteScan} data-testid="invite-scan">
                <QrCode text={buildRoomLink(code)} label={INVITE_SCAN.label} />
                <div>
                  <strong className={styles.inviteScanTitle}>{INVITE_SCAN.title}</strong>
                  <p className={styles.inviteScanText}>{INVITE_SCAN.body}</p>
                </div>
              </div>
            )}
            {inviteAskLine !== null ? (
              <p className={styles.cardText} data-testid="invite-ask">
                {inviteAskLine}
              </p>
            ) : (
              <p className={styles.cardText}>{INVITE_CARD.body}</p>
            )}
          </GlassPanel>
        </div>
      )}
      {/* The gated-out state, in place of the empty-room card — "nobody
          is streaming" would be the wrong story when it is our own stream
          being kept out. */}
      {gatedCardShown &&
        card(
          ATTACH_GATED_CARD.title,
          ATTACH_GATED_CARD.body,
          <Button onClick={() => setSecretPromptOpen(true)}>Enter the secret</Button>,
        )}
      {gatedOut && !gatedCardShown && (
        <button
          type="button"
          className={[styles.topPill, styles.gatedPill].join(' ')}
          data-testid="attach-gated-pill"
          onClick={() => setSecretPromptOpen(true)}
        >
          {ATTACH_GATED_PILL}
        </button>
      )}

      {/* R99 (docs/102 §5.2): a room that isn't a call has no call bar, so
          OBS's status while armed and not live is a pill at the top. */}
      {!capable && joined && obsStatus && (
        <div className={[styles.topPill, styles.obsPill].join(' ')} role="status" data-testid="obs-pill">
          <span className={obsStatus.problem ? styles.obsDotProblem : styles.pulse} aria-hidden="true" />
          <span className={styles.obsPillText}>
            <strong>{obsStatus.title}</strong>
            {obsStatus.body && <span className={styles.obsPillBody}>{obsStatus.body}</span>}
          </span>
          <a href={obs.pageHref} target="_blank" rel="noopener" className={styles.obsPillLink}>
            {OBS_PAGE_LABEL} ↗
          </a>
          <button type="button" className={styles.obsPillLink} onClick={obs.disarm}>
            {OBS_CANCEL_LABEL}
          </button>
        </div>
      )}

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
          hasMenu={faceMenuHasParts(call.menuParts(phoneCall.speaker.person))}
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
          hasMenu={(person) => faceMenuHasParts(call.menuParts(person))}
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
          onShareDesktop={desktopAction ? shareFromDesktop : null}
          onShareObs={obsOffered ? shareFromObs : null}
          obsNote={obsShareNote(obs.key?.broadcastId ?? null)}
          obs={barObs}
          onLeave={leaveRoom}
          hidden={!showChrome}
          popover={barPopover}
          onPopover={setBarPopover}
          onBusyChange={setBarBusy}
          windowWidthPx={rootSize.width}
          onAboveBox={onAboveBox}
          sharing={sharing ? (share.phase === 'sharing' ? 'on' : 'busy') : ownIsObs || companionId !== null ? 'on' : null}
          onStopSharing={sharing ? stopSharing : ownIsObs ? stopObsSharing : desktop.stopCompanion}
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
      <div
        className={[styles.header, showChrome ? '' : styles.headerHidden].join(' ')}
        data-panel={sideOpen ? 'true' : 'false'}
        data-testid="room-header"
      >
        <div className={styles.headerLeft}>
          {/* The code chip is the share control, as the stream code chip
              is on a plain stream: click copies the room link (the More
              menu offers both copies). */}
          <CodeChip
            room
            code={code}
            copyLabel={shareable ? 'Share link' : 'Copy link'}
            share={shareable}
            copied={linkCopied}
            onCopy={shareable ? shareLink : copyLink}
          />
          {creatorBadge}
          <RoomCountChip streaming={streaming} watching={watching} />
        </div>
        <div className={styles.headerRight}>
          {voiceButton}
          {waitingCount > 0 ? (
            <span className={askStyles.badged}>
              <IconButton
                label={peopleWaitingLabel(panelOpen ? 'Hide people and chat' : 'People and chat', waitingCount)}
                aria-pressed={panelOpen}
                onClick={togglePanel}
              >
                <PeopleIcon />
              </IconButton>
              <span className={askStyles.badge} aria-hidden="true" data-testid="people-badge">
                {waitingCount}
              </span>
            </span>
          ) : (
            <IconButton
              label={panelOpen ? 'Hide people and chat' : 'People and chat'}
              aria-pressed={panelOpen}
              onClick={togglePanel}
            >
              <PeopleIcon />
            </IconButton>
          )}
        </div>
      </div>
      ))}

      {chromeReady && (
      <div
        className={[styles.footer, showChrome ? '' : styles.footerHidden].join(' ')}
        data-panel={sideOpen ? 'true' : 'false'}
        // The What to show popover opens over the voice dock's band.
        data-raised={visOpen ? 'true' : undefined}
        // Voice in the row with room to spare: the footer centres it
        // (room.module.css); otherwise it sits evenly between the groups.
        data-voice={voiceSlot && voiceFit === 'centre' ? 'centre' : undefined}
        data-testid="room-footer"
        ref={footerRef}
      >
        <div ref={footerLeftRef} className={styles.footerLeft}>
          {/* R91 (docs/95 OD8, D8): a room with cameras arranges its own
              stage. With two or more screens on it, this is the one choice:
              all of them, or one big. Not on a phone, which is Focus only. */}
          {screensSwitch && (
            <div className={styles.segment} role="radiogroup" aria-label={SCREENS_LABEL} data-testid="call-screens">
              <button
                type="button"
                role="radio"
                aria-checked={callScreens === 'all'}
                className={styles.segmentBtn}
                onClick={() => setCallScreens('all')}
              >
                <FitIcon /> <span className={styles.segmentLabel}>{ALL_SCREENS_LABEL}</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={callScreens === 'one'}
                className={styles.segmentBtn}
                onClick={() => setCallScreens('one')}
              >
                <FocusIcon /> <span className={styles.segmentLabel}>{ONE_BIG_LABEL}</span>
              </button>
            </div>
          )}
          {/* Dimmed under None: the layout is kept, nothing is laid out
              (picking one leaves None, D8). Not in a room with cameras. */}
          {!capable && (
            <div
              className={styles.segment}
              role="radiogroup"
              aria-label="Layout"
              data-dim={visibility === 'none' ? 'true' : undefined}
            >
              <button
                type="button"
                role="radio"
                aria-checked={mode === 'grid'}
                className={styles.segmentBtn}
                onClick={() => setMode('grid')}
              >
                <GridIcon /> <span className={styles.segmentLabel}>Grid</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={mode === 'fit'}
                className={styles.segmentBtn}
                onClick={() => setMode('fit')}
                title="Size each stream to its own shape"
              >
                <FitIcon /> <span className={styles.segmentLabel}>Fit</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={mode === 'focus'}
                className={styles.segmentBtn}
                onClick={() => setMode('focus')}
              >
                <FocusIcon /> <span className={styles.segmentLabel}>Focus</span>
              </button>
            </div>
          )}
          <VisibilityControl
            visibility={visibility}
            streams={numbered}
            shownIds={shownIds}
            ownId={ownId}
            preview={own?.preview != null}
            open={visOpen}
            onOpenChange={setVisOpen}
            onVisibility={(v) => changeVis((s) => setVisibility(s, v, roomIds))}
            onToggle={(id) => changeVis((s) => toggleStream(s, id, roomIds))}
          />
          {/* A phone picks the quality from ⋮ (F16): the pill showed "B…". */}
          {!compact && (
            <button
              ref={presetButtonRef}
              type="button"
              className={styles.presetPill}
              aria-haspopup="menu"
              aria-expanded={presetMenu != null}
              aria-label={`Playback quality: ${presetLabel(preset)}`}
              onClick={(e) => {
                if (presetMenu) {
                  setPresetMenu(null);
                  return;
                }
                const r = e.currentTarget.getBoundingClientRect();
                setMenu(null);
                setPresetMenu({ x: r.right, y: r.top - 6 });
              }}
            >
              <span className={styles.presetLabel}>{presetLabel(preset)}</span>
              <span className={styles.presetCaret} aria-hidden="true">
                ▾
              </span>
            </button>
          )}
        </div>
        {voiceSlot}
        <div ref={footerRightRef} className={styles.footerRight}>
          <VolumeControl
            className={styles.master}
            compact={compact}
            label="Master volume"
            muteLabel="Mute all"
            unmuteLabel="Unmute all"
            volume={masterVolume}
            muted={masterMuted}
            onVolume={setMaster}
            onMutedChange={muteMaster}
            onOpenChange={setMasterOpen}
          />
          {/* The shared order on every stage view: … stats · settings · ⋮ ·
              fullscreen · exit. A host (the broadcaster) adds its stats and
              settings before ⋮ and Stop beside Leave. */}
          {footerActions}
          {statsTarget !== null && (
            <IconButton
              label={statsTile !== null ? 'Hide stats' : 'Show stats'}
              className={styles.statsBtn}
              onClick={toggleStats}
            >
              <StatsIcon />
            </IconButton>
          )}
          <IconButton
            ref={menuButtonRef}
            label="More options"
            aria-haspopup="menu"
            aria-expanded={menu != null}
            onClick={(e) => {
              if (menu) {
                setMenu(null);
                return;
              }
              const r = e.currentTarget.getBoundingClientRect();
              setPresetMenu(null);
              setMenu({ x: r.right, y: r.top - 6 });
            }}
          >
            <MoreIcon />
          </IconButton>
          {/* On a phone the footer has no width to spare: fullscreen is in
              ⋮ there, as it always is. */}
          <IconButton
            label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            className={styles.fullscreenBtn}
            onClick={() => toggleFullscreen()}
          >
            {isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
          </IconButton>
          {footerExit}
          {/* A room with cameras leaves from its call bar (docs/95 OD11). */}
          {!capable && (
            <IconButton label={LEAVE_LABEL} tone="danger" onClick={leaveRoom}>
              <LeaveIcon />
            </IconButton>
          )}
        </div>
      </div>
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
            desktopAction={canStartStreaming && !obsArmedNow ? desktopAction : null}
            obsAction={
              obsOffered && !obsArmedNow
                ? {
                    href: obs.pageHref,
                    onClick: (e) => {
                      e.preventDefault();
                      shareFromObs();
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
        />
      )}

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
          items={presetItems}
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
          initial={linkPrefill ?? ''}
          onSubmit={(n) => {
            saveNickname(n);
            setNicknameState(n);
          }}
          onSkip={() => setGuest(true)}
        />
      )}
      {editingNick && (
        <NicknamePrompt initial={shownNickname} editing onSubmit={submitNickname} onCancel={() => setEditingNick(false)} />
      )}
      {secretPromptOpen && (
        <AttachSecretPrompt onSubmit={submitAttachSecret} onCancel={() => setSecretPromptOpen(false)} />
      )}
      {share.prompt}
      {camera.terms.open && (
        <TermsPromptModal lead={CAMERA_TERMS_LEAD} onCancel={camera.terms.cancel} onAccept={camera.terms.accept} />
      )}

      <ServerIndicator />
    </div>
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
  const [preset, setPreset] = useState<string | null | undefined>(undefined);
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
