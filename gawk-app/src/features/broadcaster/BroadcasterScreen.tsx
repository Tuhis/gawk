import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import styles from './broadcaster.module.css';
import { LadderPicker } from '../stream/LadderPicker';
import { DeliveryPicker } from '../stream/DeliveryPicker';
import { EncoderSettingsPanel } from '../stream/EncoderSettingsPanel';
import { useCodecMatrices, useSupportMatrix } from '../stream/useSupportMatrix';
import { Button } from '../../ui/Button';
import { GlassPanel } from '../../ui/GlassPanel';
import { IconButton } from '../../ui/IconButton';
import { Toast } from '../../ui/Toast';
import { AudienceChip, CodeChip, LiveBadge, RoomCountChip } from '../../ui/Chips';
import {
  CloseIcon,
  FullscreenExitIcon,
  FullscreenIcon,
  GearIcon,
  HomeIcon,
  MoreIcon,
  PeopleIcon,
  PlayIcon,
  ScreenIcon,
  StatsIcon,
  StopIcon,
} from '../../ui/Icons';
import { BroadcasterStatsOverlay } from './BroadcasterStatsOverlay';
import { BroadcastStartError, type BroadcastSessionLike, type BroadcastStats } from '../../transport/broadcaster';
import { readVisibility } from '../../lib/visibility';
import { createBroadcastSession } from './workerBroadcastSession';
import { acquireDisplayStream, type DisplayStreamGrant } from '../../media/capture';
import type { EncoderConfigured } from '../../media/encoder';
import type { ResolutionSelection } from '../../media/ladder';
import { DEFAULT_CAPTURE_CONFIG, type CaptureConfig } from '../../media/types';
import {
  deliveryFromStore,
  encoderSettingsFromStore,
  useBroadcastSettingsStore,
} from '../../state/broadcastSettingsStore';
import { resolvedUrlIsDefault, selectCertHashList, useTransportStore } from '../../state/transportStore';
import { allowCustomRelays, requiresPublishSecret, SITE_DOWNLOAD_URL } from '../../config';
import { ServerIndicator } from '../servers/ServerIndicator';
import { ServerPickerPanel } from '../servers/ServerPickerPanel';
import { acceptCurrentTerms, hasAcceptedCurrentTerms } from '../terms/acceptance';
import { DiagnosticsBuffer } from '../../lib/diagnostics';
import { useTelemetryCollector } from '../../lib/useTelemetry';
import type { TelemetryHelloMessage } from '../../transport/wire';
import type { LocalRelayEvent } from '../../transport/local-relay';
import { buildViewLink, canShareLinks, nonDefaultRelayOrigin, shareLinkOrCopy } from '../../lib/shareLink';
import {
  buildDesktopBroadcastLink,
  claimAutomaticHandoff,
  desktopHandoffOffered,
  launchDesktopLink,
  loadDesktopAppKnown,
  loadHandoffAuto,
  saveHandoffAuto,
} from '../../lib/desktopLink';
import { DesktopHandoffModal, type HandoffModalKind } from './DesktopHandoffModal';
import { PublishSecretModal, SECRET_MAYBE_REQUIRED_NOTE, TermsPromptModal } from './PublishPrompts';
import { ObsWayIn } from '../obs/ObsWayIn';
import { obsWayInOffered } from '../obs/availability';
import { relayHost } from '../../lib/relayUrl';
import { STATS_HOTKEY } from '../../lib/hotkeys';
import { useHotkey } from '../../lib/useHotkey';
import { useFullscreen } from '../../lib/useFullscreen';
import { ContextMenu, type MenuItem } from '../../ui/ContextMenu';
import { useEscape } from '../../lib/useEscape';
import { useWakeLock } from '../../lib/useWakeLock';
import { useAutoHide } from '../../lib/useAutoHide';
import { fmt } from '../../lib/format';
import { HOME } from '../../routing';
import { log } from '../../lib/logger';
import { RoomView, type RoomHeaderContext } from '../room/RoomScreen';
import type { RoomTarget } from '../../transport/room-session';
import { bytesToHex } from '../../transport/connection';
import { useRoomStore } from '../../state/roomStore';
import { parseGrant, readGrant, type RoomGrant } from '../room/grantHandoff';
import { takeRoomReturn } from '../room/roomReturn';
import { BACKGROUND_STOP_NOTE, BackgroundWatchdog } from './backgroundWatchdog';
import {
  enterStream,
  leaveUnreachableLocalRelay,
  noteLocalRelay,
  probeHomeForOffer,
  setBroadcasterLive,
  willFollowOffers,
} from '../pop/switch';
import { usePopStore } from '../pop/popStore';
import { isWallHidden } from '../pop/wall';
import { PartyWallLine } from '../pop/PartyWallLine';
import { sentQuality, UPLINK_NOTICE_PILL, uplinkNoticeSentence } from './uplinkNotice';
import { loadNickname, sanitizeNickname } from '../room/roomPrefs';
import { CREATE_WITH_CAMERAS_LABEL } from '../room/roomCopy';
import { parseRoomLink } from '../../lib/roomCode';
import { MAX_ROOM_LABEL_LEN } from '../../transport/wire';
// Capture and audio guidance is gated on the real audio capability (never UA
// sniffing) and never sits on the start path.
import {
  AUDIO_SETTINGS,
  AUDIO_SETTINGS_TOUCH,
  AUDIO_TIP,
  DESKTOP_CARD_TEXT,
  PHONE_CARD_TEXT,
  PHONE_TIPS,
  audioGuidanceForBrowser,
  audioLaneSupported,
  audioReactiveNote,
  captureSurfaceNote,
  dismissHint,
  HINT_AUDIO_MISSING_KEY,
  HINT_WINDOW_SHARE_KEY,
  isHintDismissed,
  NATIVE_TIP,
  type TipCopy,
  WHOLE_SCREEN_TIP,
} from './captureGuidance';
import { screenShareSupport, unsupportedCopy } from './phoneCapture';
import { useTouch } from '../../lib/touch';

// The viewer's idle period (ViewerScreen CONTROL_IDLE_MS): the plain live
// stage's bars fade after it (F13).
const LIVE_IDLE_MS = 3000;

type Status = 'idle' | 'connecting' | 'broadcasting' | 'reconnecting' | 'stopping' | 'error';

// A room chosen before the broadcast is live, joined — or, for `create`,
// minted — the moment it is. `nickname` undefined ⇒ the room view asks /
// remembers as usual; a string or null is an answer the hop from a room
// already has (roomReturn.ts).
type PendingRoom =
  | { kind: 'join'; code: string; grant: RoomGrant | null; nickname: string | null | undefined }
  | { kind: 'create' };

// System audio is always requested. capture.ts owns the degradation (a
// browser that can't start a source gets a video-only grant, reported as
// audioState 'unavailable'), so there is nothing to decide here. The
// `#/debug/*` surfaces keep plain DEFAULT_CAPTURE_CONFIG, audio absent.
const BROADCASTER_CAPTURE_CONFIG: CaptureConfig = { ...DEFAULT_CAPTURE_CONFIG, audio: true };

// Stops a display grant after a failed start. A start that fails before the
// session consumed the grant (a connect failure) would otherwise leave the
// capture indicator on for a stream nobody owns; stopping tracks the session
// already stopped is a no-op.
function releaseGrant(grant: Promise<DisplayStreamGrant>): void {
  void grant.then(
    ({ stream }) => {
      for (const t of stream.getTracks()) t.stop();
    },
    () => {},
  );
}

function selectionLabel(selection: ResolutionSelection): string {
  if (selection === 'auto') return 'auto';
  return selection === 'native' ? 'native' : `${selection}p`;
}

// One tip line. When the copy names the native apps, the name is a link to
// the download page — the only place this UI sends someone to fetch software.
function TipLine({ copy }: { copy: TipCopy }) {
  return (
    <p className={styles.tipText}>
      {copy.before}
      {copy.link && (
        <a href={SITE_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
          {copy.link}
        </a>
      )}
      {copy.after}
    </p>
  );
}

// The production broadcaster: the preview is the hero, controls float over it
// and encoder feedback shows as quiet badges. A restart reclaims the previous
// broadcast ID and falls back to minting a new one.
// `linkNickname`: a `#/broadcast?nick=` link's name (linkNickname.ts).
// `linkDesktop`: a `#/broadcast?desktop=1` link asking for the desktop app
// (R67, docs/69 D9).
export function BroadcasterScreen({
  linkNickname = null,
  linkDesktop = false,
}: { linkNickname?: string | null; linkDesktop?: boolean } = {}) {
  const pipelineRef = useRef<BroadcastSessionLike | null>(null);
  const unmountedRef = useRef(false);
  // The display grant of the latest start. The screen owns it (handleStart
  // requests it in the click), so the unmount cleanup releases it: leaving
  // mid-connect stops a session that never consumed it and whose start()
  // never settles, and the share indicator would otherwise stay on.
  const grantRef = useRef<Promise<DisplayStreamGrant> | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [status, setStatus] = useState<Status>('idle');
  const [sourceStream, setSourceStream] = useState<MediaStream | null>(null);
  const [stats, setStats] = useState<BroadcastStats | null>(null);
  const [encoderInfo, setEncoderInfo] = useState<EncoderConfigured | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The error ended a broadcast that had been live (an operator kill, a
  // newer session taking the code, the resume budget spent) — not a start
  // that never got going. Changes the card's title; see onError.
  const [errorWhileLive, setErrorWhileLive] = useState(false);
  const liveRef = useRef(false);
  const [broadcastId, setBroadcastId] = useState<string | null>(null);
  const [reclaimFailedNote, setReclaimFailedNote] = useState<string | null>(null);
  // The hidden-tab watchdog (backgroundWatchdog.ts): the page ends its own
  // broadcast after five minutes hidden with no frame encoded, and the note
  // explains the stop on the card the broadcaster comes back to.
  const watchdogRef = useRef(new BackgroundWatchdog());
  const [backgroundStopNote, setBackgroundStopNote] = useState<string | null>(null);
  const [resumeAttempt, setResumeAttempt] = useState<number | null>(null);
  // The relay-minted resume token, kept next to the broadcast ID (a ref, not
  // state — nothing renders it) so a manual restart can reclaim.
  const resumeTokenRef = useRef<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [secretPrompt, setSecretPrompt] = useState(false);
  const [secretDraft, setSecretDraft] = useState('');
  // Set when a secret-less connect to a non-default relay failed: the retry
  // path out of an otherwise opaque CONNECT 401.
  const [secretPromptNote, setSecretPromptNote] = useState<string | null>(null);
  // One-time terms acknowledgment, shown before the first broadcast's
  // transport connect (ahead of the secret prompt below).
  const [termsPrompt, setTermsPrompt] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [statsCopied, setStatsCopied] = useState(false);

  // `roomTarget` set ⇒ the page renders the room view in place of the
  // preview, with the publish session untouched in pipelineRef — no hash
  // change, the broadcast never stops.
  //
  // A room can only be joined by a LIVE broadcast (the attach is proven with
  // the resume token, which does not exist before the relay minted the ID),
  // so a room chosen before the stream starts becomes `pendingRoom`: the
  // page shows what it will join, and the join fires by itself the moment
  // the broadcast is live. Sources: a room's "start streaming here"
  // (roomReturn.ts — carrying the nickname already answered there), a
  // `#/broadcast?room=` link (the same stash, no nickname yet), and the
  // Room panel's join or create used from the pre-start card.
  const [roomReturn] = useState(takeRoomReturn);
  const [pendingRoom, setPendingRoom] = useState<PendingRoom | null>(() =>
    roomReturn
      ? { kind: 'join', code: roomReturn.code, grant: readGrant(roomReturn.code), nickname: roomReturn.nickname }
      : null,
  );
  // The nickname to bring into the room view without asking: the hop's
  // answer, else the room view asks / remembers as usual (undefined).
  const [roomNickname, setRoomNickname] = useState<string | null | undefined>(() =>
    roomReturn ? roomReturn.nickname : undefined,
  );
  // One field for a code or a link (parseRoomLink reads both).
  const [roomDraft, setRoomDraft] = useState('');
  const [roomPanelOpen, setRoomPanelOpen] = useState(false);
  // The name is one line ("Joining as …") until Change opens its field; it
  // opens by itself when there is no name yet. Escape restores the name the
  // edit started from.
  const [nameEditing, setNameEditing] = useState(false);
  const focusNameRef = useRef(false);
  const nameBeforeEditRef = useRef('');
  const [roomTarget, setRoomTarget] = useState<RoomTarget | null>(null);
  const [roomGrant, setRoomGrant] = useState<RoomGrant | null>(null);
  // The room view as the publish callbacks see it: they are made once per
  // start, so they read the current room through refs, and leaving updates
  // the ref at once (an onError and the onEnded after it land in one tick).
  const roomTargetRef = useRef<RoomTarget | null>(null);
  const roomGrantRef = useRef<RoomGrant | null>(null);
  useLayoutEffect(() => {
    roomTargetRef.current = roomTarget;
    roomGrantRef.current = roomGrant;
  }, [roomTarget, roomGrant]);
  // The page's room exists only for a live broadcast, so any end of the
  // broadcast takes the page out of the room view (the room session, and
  // any voice call in it, close with the view). A normal end keeps the room
  // as the pending room, so Start rejoins it — the desktop's stop-then-resume
  // shape (docs/64 D9) — as its creator when the room handed us the token.
  // A failure only leaves: its card says what happened.
  const leaveRoomWithBroadcast = useCallback((keepPending: boolean) => {
    const target = roomTargetRef.current;
    if (!target) return;
    roomTargetRef.current = null;
    setRoomTarget(null);
    if (!keepPending) return;
    const snap = useRoomStore.getState().snapshot;
    const code = target.kind === 'join' ? target.code : (snap?.code ?? '');
    if (code === '') return; // a mint that never got its code: nothing to rejoin
    const sameRoom = snap !== null && snap.code.toLowerCase() === code.toLowerCase();
    const grant: RoomGrant | null =
      sameRoom && snap.creatorToken.length > 0
        ? { kind: 'creator', tokenHex: bytesToHex(snap.creatorToken) }
        : roomGrantRef.current;
    setPendingRoom({ kind: 'join', code, grant, nickname: undefined });
  }, []);
  // A link's name prefills the field only when no name is remembered (a
  // remembered one wins); while it is still the name in the field, the room
  // view asks before using it.
  const [linkNick] = useState(() => (loadNickname() === null ? linkNickname : null));
  const [roomLabel, setRoomLabel] = useState(() => roomReturn?.nickname ?? linkNick ?? loadNickname() ?? '');
  // R79 (docs/80 D14, §11.1 C3): the new room asks for voice. Offered without
  // knowing whether the relay has a bridge — the mint is the first moment it
  // could say — and a relay without one ignores the request.
  const [roomVoice, setRoomVoice] = useState(false);
  // R89 (docs/93 D25): and for cameras, the same way: unchecked every time,
  // never remembered, and a relay without them ignores the request.
  const [roomCameras, setRoomCameras] = useState(false);

  // R67 (docs/69): the desktop app as the other way to broadcast this. The
  // offer sits under Start on desktop OSes; a launch opens a modal over the
  // card and never touches the browser path underneath (G7, D6).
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
  // The resume token is a ref (nothing renders it); this mirrors "the token
  // has arrived" for the pending-room effect below.
  const [resumeReady, setResumeReady] = useState(false);
  const [roomNote, setRoomNote] = useState<string | null>(null);
  // Bumped on every publish auto-resume so the room view re-sends Attach.
  const [attachEpoch, setAttachEpoch] = useState(0);
  // Set by the own tile's Detach: the broadcast stays live and the
  // broadcaster stays in the room as a participant; no re-attach follows.
  const [ownDetached, setOwnDetached] = useState(false);

  // Audio capability answered once, by feature detection. Drives the
  // browser-aware copy and gates the runtime audio-missing note — Firefox
  // (unsupported) is never nagged about audio it cannot have.
  const [audioSupported] = useState(() => audioLaneSupported());
  const guidance = audioGuidanceForBrowser(audioSupported);
  // Reactive notes are an onboarding aid: dismissible, and the dismissal is
  // remembered so an experienced broadcaster is never nagged.
  const [audioHintDismissed, setAudioHintDismissed] = useState(() =>
    isHintDismissed(HINT_AUDIO_MISSING_KEY),
  );
  const [windowHintDismissed, setWindowHintDismissed] = useState(() =>
    isHintDismissed(HINT_WINDOW_SHARE_KEY),
  );
  // Controlled (not native <details>) so the reveal animates its real height in
  // both directions — the card's height is content-driven, so it reflows
  // smoothly with it instead of snapping.
  const [tipsOpen, setTipsOpen] = useState(false);
  // Mobile review F1: a browser with no screen sharing (Android, Safari
  // before iOS 27) is told so before the tap, and a touch screen that can
  // share (Safari on iOS 27) gets a phone's words.
  const [shareSupport] = useState(screenShareSupport);
  const touch = useTouch();
  const [pageLinkCopied, setPageLinkCopied] = useState(false);
  const sendPageToComputer = useCallback(() => {
    const url = window.location.href;
    const copy = () =>
      void navigator.clipboard?.writeText(url).then(() => {
        setPageLinkCopied(true);
        setTimeout(() => setPageLinkCopied(false), 1800);
      });
    shareLinkOrCopy({ url, text: 'Open this on a computer to start a gawk stream' }, copy);
  }, []);

  // Rolling stat samples backing "Copy diagnostics" + the sent bitrate.
  const diagRef = useRef(new DiagnosticsBuffer<BroadcastStats>());

  // The send-side telemetry collector samples the same objects the overlay
  // renders and the diagnostics buffer holds — a pipe, not a measurement.
  const telemetry = useTelemetryCollector<BroadcastStats>('broadcaster');

  const resolutionSelection = useBroadcastSettingsStore((s) => s.resolutionSelection);
  // The upload notice's sentence, which describes its pill (docs/75 §6).
  const uplinkNoteId = useId();

  // Probe matrices for picker + codec-pin annotations — advisory only; the
  // overlay's Encode mode row shows the runtime truth. The per-codec set is
  // the expensive one and only probes once the settings panel is open.
  const supportMatrix = useSupportMatrix();
  const codecMatrices = useCodecMatrices(settingsOpen);

  const [showServerPicker, setShowServerPicker] = useState(false);
  const resolvedServerUrl = useTransportStore((s) => s.serverUrl);
  // R33 (docs/83 U3): a gateway, the deployment's own relay, a desktop.
  const obsWayIn = obsWayInOffered(resolvedServerUrl);

  // The `gawk://broadcast` link for what this card would start: the pending
  // room, the name in the field, and the relay when it isn't the default
  // (docs/69 D3). Rebuilt on every render, so it follows the room chip, the
  // name and the server picker (resolvedServerUrl above subscribes to it).
  const handoffHref = buildDesktopBroadcastLink({
    room: pendingRoom?.kind === 'join' ? pendingRoom.code : null,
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

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.srcObject = sourceStream;
    if (sourceStream) void el.play().catch(() => { /* autoplay races on mount */ });
  }, [sourceStream]);

  const handleStart = useCallback(async () => {
    if (pipelineRef.current) return;
    // Open the screen picker now, inside the click, and hand the grant to the
    // session: Safari honours getDisplayMedia only from the user-gesture
    // handler itself, and the worker boot + relay connect that precede
    // capture outlast it ("getDisplayMedia must be called from a user gesture
    // handler"); Chromium's ~5 s activation window hides this. Nothing
    // may be awaited above this line. A reclaim that falls back to a mint
    // reuses the same grant — one picker per click.
    const grant = acquireDisplayStream(BROADCASTER_CAPTURE_CONFIG);
    // A cancelled picker surfaces through the session that consumes the
    // grant (phase 'capture'); this only keeps an unconsumed one quiet.
    grant.catch(() => {});
    grantRef.current = grant;
    const { serverUrl, publishSecret } = useTransportStore.getState();
    const certHashHex = selectCertHashList(useTransportStore.getState());
    // R74 (docs/76 items 43.7 and 34): lr=1 while this tab would follow an
    // offer, and a party-wall Hide remembered for this PoP's wall, so the
    // broadcast never flashes onto it.
    const popInfo = usePopStore.getState().info;
    const localRelay = {
      followOffers: willFollowOffers(),
      wallHidden: popInfo !== null && popInfo.relayUrl === serverUrl && isWallHidden(popInfo.info.wallCode),
    };
    setError(null);
    setErrorWhileLive(false);
    liveRef.current = false;
    setStats(null);
    setEncoderInfo(null);
    // Fresh sample window per broadcast: the pipeline's cumulative counters
    // restart at zero, and mixing sessions would poison the derived rates.
    diagRef.current = new DiagnosticsBuffer<BroadcastStats>();
    watchdogRef.current.reset();
    setBackgroundStopNote(null);

    const makeCallbacks = (afterFailedReclaim: boolean) => ({
      onSourceStream: (s: MediaStream) => {
        liveRef.current = true;
        setSourceStream(s);
        setStatus('broadcasting');
      },
      onEncoderConfigured: (info: EncoderConfigured) => setEncoderInfo(info),
      onCapturePathChosen: () => {},
      onStats: (s: BroadcastStats) => {
        // Tab visibility is merged on the main thread because `document` does
        // not exist in the broadcast worker. A backgrounded broadcaster is not
        // the same failure as a stalled one — capture itself is throttled when
        // the tab is hidden — and only the document can tell them apart.
        const next: BroadcastStats = { ...s, ...readVisibility() };
        diagRef.current.push(next);
        telemetry.sample(next);
        setStats(next);
        // Five minutes hidden with no frame encoded: this tab is the stale
        // broadcaster the relay cannot tell from a paused game — end it here,
        // where the difference is known (backgroundWatchdog.ts).
        if (watchdogRef.current.sample(next.documentHidden === true, next.encodedFrames, Date.now())) {
          telemetry.event('background-stop');
          setBackgroundStopNote(BACKGROUND_STOP_NOTE);
          setStatus('stopping');
          void pipelineRef.current?.stop();
        }
      },
      onBroadcastId: (id: string) => {
        setBroadcastId(id);
        setReclaimFailedNote(
          afterFailedReclaim ? 'Reclaim failed (expired/taken); started a new stream.' : null,
        );
      },
      onResumeToken: (token: string) => {
        resumeTokenRef.current = token;
        setResumeReady(true);
      },
      // Session death mid-broadcast is not terminal: amber "reconnecting"
      // until the transport auto-resume re-attaches.
      onReconnecting: (info: { attempt: number }) => {
        telemetry.event('reconnect', `attempt ${info.attempt}`);
        setResumeAttempt(info.attempt);
        setStatus('reconnecting');
      },
      onResumed: () => {
        telemetry.event('resumed');
        setResumeAttempt(null);
        setStatus('broadcasting');
        // The relay's grace GC may have dropped the attachment while the
        // publisher was away; the room view re-sends Attach (idempotent).
        setAttachEpoch((e) => e + 1);
      },
      onError: (err: Error) => {
        telemetry.event('error', err.message);
        setError(err.message);
        setErrorWhileLive(liveRef.current);
        setStatus('error');
        // The page's room exists only for a live broadcast: a failure takes
        // the page out of it, so the card saying what happened is what the
        // broadcaster sees — not a room view still reading LIVE.
        leaveRoomWithBroadcast(false);
      },
      onEnded: () => {
        liveRef.current = false;
        // The broadcast is over — final flush now rather than making the
        // service wait out an idle timeout to finalize the session.
        telemetry.event('ended');
        telemetry.finish();
        setSourceStream(null);
        pipelineRef.current = null;
        setStatus((prev) => (prev === 'error' ? prev : 'idle'));
        // Stop, the browser's "Stop sharing", the hidden-tab watchdog: back
        // to the card (its Start, its note), with the room pending.
        leaveRoomWithBroadcast(true);
      },
      // This session's telemetry identity. A transport auto-resume delivers a
      // new one, which begins a new telemetry session — the relay session it
      // describes really is a different one.
      onTelemetryHello: (hello: TelemetryHelloMessage) => {
        telemetry.begin(hello);
      },
      // R74: a PoP's LocalRelayInfo (where this is live, the party wall) or
      // home's offer, which a live broadcast keeps for its next one.
      onLocalRelay: (ev: LocalRelayEvent) => noteLocalRelay(ev, 'broadcaster'),
      // The relay-advertised ingest URL; the disclosure flips only when this
      // session is on a foreign relay.
      onTelemetryEndpoint: (url: string) => {
        telemetry.setAdvertisedUrl(url);
        // URL-keyed, not id-keyed: a saved duplicate of the deployment's own
        // relay is not foreign.
        if (!resolvedUrlIsDefault()) {
          useTransportStore.getState().setForeignTelemetryActive(true);
        }
      },
    });

    const { resolutionSelection: res, framerateSelection } =
      useBroadcastSettingsStore.getState();
    let activeId = broadcastId;
    let triedReclaim = false;

    if (activeId) {
      triedReclaim = true;
      setStatus('connecting');
      const pipeline = await createBroadcastSession(
        BROADCASTER_CAPTURE_CONFIG,
        serverUrl,
        // The reclaim needs the resume token from the prior session.
        { certHashHex, publishSecret, resumeToken: resumeTokenRef.current ?? undefined, ...localRelay },
        makeCallbacks(false),
        activeId,
        grant,
      );
      if (unmountedRef.current) {
        void pipeline.stop();
        return;
      }
      pipeline.setLadder(res, framerateSelection);
      pipeline.setEncoderSettings(encoderSettingsFromStore());
      pipeline.setDelivery(deliveryFromStore());
      pipelineRef.current = pipeline;
      try {
        await pipeline.start();
        return;
      } catch (e) {
        pipelineRef.current = null;
        if (!(e instanceof BroadcastStartError) || e.phase !== 'connect') {
          const err = e instanceof Error ? e : new Error(String(e));
          log.error(err);
          releaseGrant(grant);
          // A start() rejection fires no onEnded (the rejection is our error
          // surface), and a capture-phase failure lands after onSourceStream
          // already flipped the stage to LIVE — reset it here or the screen
          // is stranded on a dead LIVE stage with the error card unreachable.
          setSourceStream(null);
          setError(err.message);
          setStatus('error');
          return;
        }
        log.warn('Reclaim failed, falling back to mint:', e);
        setBroadcastId(null);
        resumeTokenRef.current = null;
        // The latch goes with the token: the minted session reports its ID
        // and goes live before its own token arrives, and a stale `true` here
        // would let a pending room dial as a viewer with nothing to attach.
        setResumeReady(false);
        activeId = null;
      }
    }

    setStatus('connecting');
    const pipeline = await createBroadcastSession(
      BROADCASTER_CAPTURE_CONFIG,
      serverUrl,
      { certHashHex, publishSecret, ...localRelay },
      makeCallbacks(triedReclaim),
      undefined,
      grant,
    );
    if (unmountedRef.current) {
      void pipeline.stop();
      return;
    }
    pipeline.setLadder(res, framerateSelection);
    pipeline.setEncoderSettings(encoderSettingsFromStore());
    pipeline.setDelivery(deliveryFromStore());
    pipelineRef.current = pipeline;
    try {
      await pipeline.start();
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      log.error(err);
      releaseGrant(grant);
      // Same stage reset as the reclaim catch above: no onEnded follows a
      // start() rejection.
      setSourceStream(null);
      pipelineRef.current = null;
      // A connect-phase failure against a non-default relay with no secret
      // presented is offered as "may require a publish secret" + retry — the
      // relay answers a missing secret with a 401 the browser surfaces
      // opaquely, so without this the foreign-secured-relay case dead-ends
      // indistinguishable from "unreachable".
      const resolved = useTransportStore.getState();
      if (e instanceof BroadcastStartError && e.phase === 'connect' && resolved.resolvedSource === 'pop') {
        // R74: a followed PoP has no publish secret to ask for. It answered
        // the probe and then refused or vanished: go back to home, so Try
        // again starts there (docs/76 item 43.5, no retry loop).
        leaveUnreachableLocalRelay();
      } else if (
        e instanceof BroadcastStartError &&
        e.phase === 'connect' &&
        resolved.resolvedSource !== 'default' &&
        publishSecret === ''
      ) {
        setStatus('idle');
        setSecretDraft('');
        setSecretPromptNote(SECRET_MAYBE_REQUIRED_NOTE);
        setSecretPrompt(true);
        return;
      }
      setError(err.message);
      setStatus('error');
    }
  }, [broadcastId, telemetry, leaveRoomWithBroadcast]);

  const handleStop = useCallback(async () => {
    if (!pipelineRef.current) return;
    setStatus('stopping');
    // The one deliberate Stop: the relay ends the broadcast now, so viewers
    // see the ended card instead of a frozen frame (docs/79 D9).
    await pipelineRef.current.stop({ end: true });
  }, []);

  // Past the terms gate: ask for a publish secret first when one is called
  // for. The decision is per resolved server, not per deployment —
  // config.requirePublishSecret governs only the pinned default
  // (pre-filled with any stored value so returning broadcasters just
  // confirm); any other resolved server prompts exactly when its entry holds
  // no secret. Otherwise start straight away.
  const proceedStart = useCallback(() => {
    const { publishSecret, resolvedSource } = useTransportStore.getState();
    // A PoP a followed offer switched to (R74) runs gawk-relay's profile,
    // which has no publish secret.
    const needsPrompt =
      resolvedSource === 'pop'
        ? false
        : resolvedSource === 'default'
          ? requiresPublishSecret()
          : publishSecret === '';
    if (needsPrompt) {
      setSecretDraft(publishSecret);
      setSecretPromptNote(null);
      setSecretPrompt(true);
      return;
    }
    void handleStart();
  }, [handleStart]);

  // "Start a stream" entry point. The terms acknowledgment gate comes
  // first — before connect, before the secret prompt — so nothing
  // touches the transport until the broadcaster has accepted (once per terms
  // version). Viewers are never gated; only broadcasting carries the gate.
  const beginStart = useCallback(() => {
    if (!hasAcceptedCurrentTerms()) {
      setTermsPrompt(true);
      return;
    }
    proceedStart();
  }, [proceedStart]);

  const acceptTermsAndContinue = useCallback(() => {
    acceptCurrentTerms();
    setTermsPrompt(false);
    proceedStart();
  }, [proceedStart]);

  const submitSecret = useCallback(() => {
    // Per-resolved-server storage: the setter writes to whatever entry
    // the store resolves to — the default's record, a saved entry, or
    // session-only memory for an unsaved link override.
    useTransportStore.getState().setPublishSecret(secretDraft.trim());
    setSecretPrompt(false);
    setSecretPromptNote(null);
    void handleStart();
  }, [secretDraft, handleStart]);

  const handleCopy = useCallback(() => {
    if (!broadcastId) return;
    const link = buildViewLink(broadcastId);
    void navigator.clipboard?.writeText(link).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  }, [broadcastId]);
  // Mobile review F9: the stream code chip opens the share sheet on a phone.
  const shareable = touch && canShareLinks();
  const shareStream = useCallback(() => {
    if (!broadcastId) return;
    shareLinkOrCopy({ url: buildViewLink(broadcastId), text: `Watch ${broadcastId} on gawk` }, handleCopy);
  }, [broadcastId, handleCopy]);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      // A session still being created (the worker boot is awaited) sees this
      // and stops instead of starting: nothing would ever stop it otherwise.
      unmountedRef.current = true;
      void pipelineRef.current?.stop();
      if (grantRef.current) releaseGrant(grantRef.current);
    };
  }, []);

  // Keep the display awake while live. Capturing a screen is not "playing
  // media" to the browser, so an idle broadcaster's OS dims and then sleeps
  // the display — and on macOS a slept display can stop delivering
  // getDisplayMedia frames, which takes the whole broadcast down rather than
  // just dimming one desk. Held through 'reconnecting': auto-resume keeps
  // capture and the encoder alive across it.
  useWakeLock(status === 'broadcasting' || status === 'reconnecting');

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
  const broadcastLive = status === 'connecting' || status === 'broadcasting' || status === 'reconnecting';
  useEffect(() => {
    setBroadcasterLive(broadcastLive);
  }, [broadcastLive]);
  useEffect(() => () => setBroadcasterLive(false), []);

  const copyDiagnostics = useCallback(() => {
    const { resolutionSelection: res, framerateSelection, hwPreference, bitrateOverride, codecOverride } =
      useBroadcastSettingsStore.getState();
    const json = diagRef.current.build({
      surface: 'broadcaster',
      broadcastId,
      encoder: encoderInfo,
      resolutionSelection: res,
      framerateSelection,
      hwPreference,
      bitrateOverride,
      codecOverride,
    });
    void navigator.clipboard?.writeText(json).then(() => {
      setStatsCopied(true);
      setTimeout(() => setStatsCopied(false), 1800);
    });
  }, [broadcastId, encoderInfo]);

  useHotkey(STATS_HOTKEY, () => setShowStats((s) => !s));

  // The two ways into a room from the broadcast page: join a code or link,
  // or create one.
  const live = status === 'broadcasting' || status === 'reconnecting';
  const canMint = live && broadcastId !== null && resumeReady;
  const enterRoom = useCallback((target: RoomTarget, grant: RoomGrant | null) => {
    setRoomGrant(grant);
    setOwnDetached(false);
    setRoomNote(null);
    setRoomPanelOpen(false);
    setPendingRoom(null);
    setRoomTarget(target);
  }, []);
  // A join chosen before the stream is live waits for it (see pendingRoom).
  const joinRoom = useCallback(
    (code: string, grant: RoomGrant | null) => {
      if (canMint) {
        enterRoom({ kind: 'join', code }, grant);
        return;
      }
      setPendingRoom({ kind: 'join', code, grant, nickname: undefined });
      setRoomNote(null);
      setRoomPanelOpen(false);
    },
    [canMint, enterRoom],
  );
  const mintRoom = useCallback(() => {
    const token = resumeTokenRef.current;
    if (!broadcastId || !token) return;
    enterRoom(
      {
        kind: 'mint',
        broadcastId,
        resumeTokenHex: token,
        label: roomLabel.trim(),
        ...(roomVoice ? { voice: true } : {}),
        ...(roomCameras ? { cameras: true } : {}),
      },
      null,
    );
  }, [broadcastId, roomLabel, roomVoice, roomCameras, enterRoom]);
  // A room is minted from a running broadcast; asked for before the
  // stream is live, it waits the same way a join does.
  const newRoom = useCallback(() => {
    if (canMint) {
      mintRoom();
      return;
    }
    setPendingRoom({ kind: 'create' });
    setRoomNote(null);
    setRoomPanelOpen(false);
  }, [canMint, mintRoom]);
  // What the one field reads, as the user types: a link's code and whether
  // it carries a key. A bare code needs no echo.
  const roomDraftParsed = parseRoomLink(roomDraft);
  const roomDraftIsLink = roomDraftParsed !== null && roomDraftParsed.code !== roomDraft.trim();
  const roomDraftGrant = roomDraftParsed?.grant ? parseGrant(roomDraftParsed.grant) : null;
  const joinRoomFromDraft = useCallback(() => {
    const parsed = parseRoomLink(roomDraft);
    if (!parsed) {
      setRoomNote('That isn’t a room code or link.');
      return;
    }
    // The link's own grant wins; else a grant a native launch stashed for
    // this code (grantHandoff.ts) still applies. A static room's attach
    // secret is not asked for here: a gated room admits us as a watcher and
    // the room view asks for it (ATTACH_GATED_CARD, AttachSecretPrompt).
    joinRoom(parsed.code, parsed.grant ? parseGrant(parsed.grant) : readGrant(parsed.code));
  }, [roomDraft, joinRoom]);
  const toggleRoomPanel = useCallback(() => {
    if (!roomPanelOpen) setNameEditing(roomLabel.trim() === '');
    setRoomPanelOpen(!roomPanelOpen);
  }, [roomPanelOpen, roomLabel]);
  // The pending room joins (or is minted) the moment the broadcast is live:
  // ID minted, resume token in hand (both arrive before onSourceStream flips
  // the stage). The hop's nickname answer, if any, goes with a join.
  useEffect(() => {
    if (!pendingRoom || !canMint) return;
    if (pendingRoom.kind === 'create') {
      mintRoom();
      return;
    }
    if (pendingRoom.nickname !== undefined) setRoomNickname(pendingRoom.nickname);
    enterRoom({ kind: 'join', code: pendingRoom.code }, pendingRoom.grant);
  }, [pendingRoom, canMint, enterRoom, mintRoom]);
  // Shown on the pre-start card and the live topbar while a room waits.
  const pendingRoomChip = pendingRoom && (
    <span className={styles.pendingRoom} role="status" data-testid="pending-room">
      <PeopleIcon />
      {pendingRoom.kind === 'create' ? (
        <span>Creates a room when live</span>
      ) : (
        <span>
          Joins room <code>{pendingRoom.code}</code> when live
        </span>
      )}
      <IconButton
        label={pendingRoom.kind === 'create' ? 'Don’t create the room' : 'Don’t join the room'}
        className={styles.hintDismiss}
        onClick={() => setPendingRoom(null)}
      >
        <CloseIcon />
      </IconButton>
    </span>
  );
  const running =
    status === 'connecting' ||
    status === 'broadcasting' ||
    status === 'reconnecting' ||
    status === 'stopping';
  const onStage = sourceStream != null;

  // F3/F5 (UX audit): the live stage has what every stage view has — a ⋮
  // with the shared skeleton and fullscreen beside the exit. Inside a room
  // the room's footer brings both (and owns the F key).
  const stageRef = useRef<HTMLDivElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const { isFullscreen, toggle: toggleFullscreen } = useFullscreen(stageRef);
  useHotkey({ key: 'f' }, () => {
    if (onStage && !roomTarget) toggleFullscreen();
  });
  // Leaving the live stage (Stop, an error, a room) leaves its fullscreen:
  // the next screen reuses the same root node, has no fullscreen control
  // and does not own the F key, so fullscreen would outlive the stage
  // (review, #920).
  const onLiveStage = onStage && !roomTarget;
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
  const liveWarning =
    status === 'reconnecting' || !!stats?.encoderPressure || !!stats?.uplinkWarning;
  const liveOverlayOpen = !!menu || settingsOpen || roomPanelOpen || showServerPicker;
  const liveBarsVisible =
    useAutoHide(LIVE_IDLE_MS, onLiveStage && !liveOverlayOpen && !liveWarning, { tapToHide: touch }) ||
    liveOverlayOpen ||
    liveWarning;

  // Esc closes the panel opened last, as on every screen (F9).
  useEscape(settingsOpen, () => setSettingsOpen(false));
  useEscape(roomPanelOpen, () => setRoomPanelOpen(false));
  useEscape(showStats, () => setShowStats(false));

  const settingsPanel = settingsOpen && (
    <>
      <div className={styles.scrim} onClick={() => setSettingsOpen(false)} />
      <GlassPanel className={styles.settings} role="dialog" aria-label="Settings">
        <div className={styles.settingsHead}>
          <span>Settings</span>
          <IconButton label="Close" onClick={() => setSettingsOpen(false)}>
            <CloseIcon />
          </IconButton>
        </div>

        <section className={styles.group}>
          <h3 className={styles.groupTitle}>Stream quality</h3>
          <LadderPicker
            matrix={supportMatrix}
            onChange={(res, fps) => pipelineRef.current?.setLadder(res, fps)}
          />
          <DeliveryPicker onChange={(delivery) => pipelineRef.current?.setDelivery(delivery)} />
        </section>

        <section className={styles.group}>
          <h3 className={styles.groupTitle}>Advanced</h3>
          <EncoderSettingsPanel
            codecMatrices={codecMatrices}
            onChange={(settings) => pipelineRef.current?.setEncoderSettings(settings)}
          />
        </section>

        {/* A read-only echo of the browser-aware audio status: audio is
            always captured, so there is no setting to offer here. */}
        <section className={styles.group}>
          <h3 className={styles.groupTitle}>Audio</h3>
          <p className={styles.settingsAudioNote}>{touch ? AUDIO_SETTINGS_TOUCH : AUDIO_SETTINGS[guidance]}</p>
        </section>

        {allowCustomRelays() && (
          <section className={styles.group}>
            <h3 className={styles.groupTitle}>Server</h3>
            <p className={styles.settingsAudioNote}>
              Broadcasting to {relayHost(resolvedServerUrl)}
            </p>
            <Button
              variant="secondary"
              disabled={running}
              onClick={() => setShowServerPicker(true)}
            >
              Change server…
            </Button>
          </section>
        )}

        <div className={styles.settingsFoot}>
          <a href="#/terms">Terms of use</a>
        </div>
      </GlassPanel>
    </>
  );

  // The Room panel, in the server picker's idiom (a topbar IconButton opening
  // a glass sheet). One field joins a code or a link, one button creates a
  // room; either, used before the stream is live, waits on the card as a
  // pending room.
  const roomPanel = roomPanelOpen && (
    <>
      <div className={styles.scrim} onClick={() => setRoomPanelOpen(false)} />
      <GlassPanel className={styles.settings} role="dialog" aria-label="Room">
        <div className={styles.settingsHead}>
          <span>Room</span>
          <IconButton label="Close" onClick={() => setRoomPanelOpen(false)}>
            <CloseIcon />
          </IconButton>
        </div>

        <section className={styles.group}>
          <h3 className={styles.groupTitle}>Join a room</h3>
          <form
            className={styles.joinRow}
            onSubmit={(e) => {
              e.preventDefault();
              joinRoomFromDraft();
            }}
          >
            <input
              className={styles.modalInput}
              value={roomDraft}
              onChange={(e) => {
                setRoomDraft(e.target.value);
                setRoomNote(null);
              }}
              placeholder="room code or link"
              aria-label="Room code or link"
              autoComplete="off"
              spellCheck={false}
            />
            <Button type="submit" disabled={roomDraft.trim() === ''}>
              Join
            </Button>
          </form>
          {roomDraftIsLink && roomDraftParsed && (
            <p className={styles.settingsAudioNote} data-testid="room-link-read">
              Room <code className={styles.roomCodeRead}>{roomDraftParsed.code}</code>
              {roomDraftGrant ? ' · key included' : ''}
            </p>
          )}
          {roomNote && <p className={styles.note}>{roomNote}</p>}
        </section>

        <div className={styles.orDivider} aria-hidden="true">
          or
        </div>

        <section className={styles.group}>
          <Button variant="secondary" onClick={newRoom}>
            <PeopleIcon /> Create a new room
          </Button>
          {/* F20 (UX audit): the options of Create, left-aligned under it as
              everything else in the sheet is, not centred as in a modal. */}
          <div className={styles.sheetChecks}>
            <label className={styles.sheetCheck}>
              <input type="checkbox" checked={roomVoice} onChange={(e) => setRoomVoice(e.target.checked)} />
              With voice chat, if the server has it
            </label>
            <label className={styles.sheetCheck}>
              <input type="checkbox" checked={roomCameras} onChange={(e) => setRoomCameras(e.target.checked)} />
              {CREATE_WITH_CAMERAS_LABEL}
            </label>
          </div>
          {!canMint && <p className={styles.settingsAudioNote}>Made when you go live.</p>}
        </section>

        <section className={styles.nameBlock}>
          {nameEditing ? (
            <>
              {/* Save (or Enter) folds the field; Escape puts the old name
                  back. Focus loss does not: nothing on screen said it
                  would. The name applies as typed, so a join or create
                  made without Save still carries it. */}
              <form
                className={styles.joinRow}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (roomLabel.trim() !== '') setNameEditing(false);
                }}
              >
                <input
                  ref={(el) => {
                    if (el && focusNameRef.current) {
                      focusNameRef.current = false;
                      el.focus();
                    }
                  }}
                  className={styles.modalInput}
                  value={roomLabel}
                  maxLength={MAX_ROOM_LABEL_LEN}
                  onChange={(e) => setRoomLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Escape') return;
                    e.stopPropagation();
                    setRoomLabel(nameBeforeEditRef.current);
                    if (nameBeforeEditRef.current.trim() !== '') setNameEditing(false);
                  }}
                  placeholder="your name"
                  aria-label="Your name"
                  autoComplete="nickname"
                  spellCheck={false}
                />
                <Button type="submit" variant="secondary" aria-label="Save name" disabled={roomLabel.trim() === ''}>
                  Save
                </Button>
              </form>
              <p className={styles.settingsAudioNote}>Shown on your stream and in the room’s people list.</p>
            </>
          ) : (
            <p className={styles.settingsAudioNote}>
              Joining as <strong className={styles.nameStrong}>{roomLabel.trim()}</strong> ·{' '}
              <button
                type="button"
                className={styles.linkBtn}
                aria-label="Change your name"
                onClick={() => {
                  focusNameRef.current = true;
                  nameBeforeEditRef.current = roomLabel;
                  setNameEditing(true);
                }}
              >
                Change
              </button>
            </p>
          )}
        </section>
      </GlassPanel>
    </>
  );

  // Top says what it is, bottom is what you do — the viewer's and the
  // room's split. The live topbar — LIVE · code · watching · badges |
  // sending · room — is the same element on the plain live stage and over
  // the room's stage: in a room it gains the room pill and its Room button
  // toggles the people panel instead of the join sheet, and it follows the
  // room's chrome fade and panel offset. The actions (stats, settings, Stop)
  // are a bottom-right bar on the plain stage and join the room's footer in
  // a room, in the order every stage view shares.
  const topbar = (room: RoomHeaderContext | null) => (
    <div
      className={[styles.topbar, (room ? room.showChrome : liveBarsVisible) ? '' : styles.chromeHidden].join(' ')}
      data-panel={room?.sideOpen ? 'true' : 'false'}
      data-testid="broadcaster-topbar"
    >
      <div className={styles.left}>
        {/* What the broadcast is, not what the page shows: a stop in flight
            (the preview still up) is no longer live. */}
        {live && <LiveBadge />}
        {broadcastId && (
          <CodeChip
            code={broadcastId}
            copyLabel={shareable ? 'Share link' : 'Copy link'}
            share={shareable}
            copied={copied}
            onCopy={shareable ? shareStream : handleCopy}
          />
        )}
        {status === 'reconnecting' && (
          <span className={`${styles.badge} ${styles.warnBadge}`}>
            Reconnecting{resumeAttempt != null ? ` (attempt ${resumeAttempt})` : ''}…
          </span>
        )}
        {stats?.viewerCount != null && <AudienceChip count={stats.viewerCount} />}
        {/* R74 (docs/76 §7.3): on a PoP, where this is live and the party
            wall's Hide / Show. Nothing anywhere else. */}
        <PartyWallLine
          className={styles.badge}
          broadcastId={broadcastId}
          resumeTokenHex={resumeReady ? resumeTokenRef.current : null}
          label={roomLabel.trim()}
        />
        {/* The room's own code and totals, the same chips a guest sees,
            grouped so its count is not read as this stream's. */}
        {room && (
          <span className={styles.roomGroup} data-testid="room-pill">
            <CodeChip room code={room.code} copyLabel="Copy link" copied={room.linkCopied} onCopy={room.copyLink} />
            <RoomCountChip streaming={room.streaming} watching={room.watching} />
          </span>
        )}
        {room?.creatorBadge}
        {renderAutoBadge(stats)}
        {stats?.encoderPressure && (
          <span className={`${styles.badge} ${styles.warnBadge}`}>
            Encoder can't keep up at {selectionLabel(resolutionSelection)}
          </span>
        )}
        {/* docs/75 RU9: frames the upload cannot carry are being dropped.
            The pill is focusable and described by its sentence, which also
            shows on hover and focus — never a hover-only title. */}
        {stats?.uplinkWarning && (
          <span className={styles.uplinkNotice}>
            <span
              className={`${styles.badge} ${styles.warnBadge}`}
              tabIndex={0}
              aria-describedby={uplinkNoteId}
            >
              {UPLINK_NOTICE_PILL}
            </span>
            <span id={uplinkNoteId} role="tooltip" className={styles.uplinkNote}>
              {uplinkNoticeSentence(selectionLabel(sentQuality(stats, resolutionSelection)))}
            </span>
          </span>
        )}
        {!room && pendingRoomChip}
      </div>
      <div className={styles.right}>
        {encoderInfo && (
          <span className={styles.sending}>
            {encoderInfo.width}×{encoderInfo.height} @ {fmt(encoderInfo.framerate, 0)}
          </span>
        )}
        {room?.voiceButton}
        {room ? (
          <IconButton
            label={room.panelOpen ? 'Hide people and chat' : 'People and chat'}
            aria-pressed={room.panelOpen}
            className={room.panelOpen ? styles.pressed : undefined}
            onClick={room.togglePanel}
          >
            <PeopleIcon />
          </IconButton>
        ) : (
          <IconButton label="Room" onClick={toggleRoomPanel}>
            <PeopleIcon />
          </IconButton>
        )}
      </div>
    </div>
  );

  const panelActions = (
    <>
      <IconButton label={showStats ? 'Hide stats' : 'Show stats'} onClick={() => setShowStats((s) => !s)}>
        <StatsIcon />
      </IconButton>
      <IconButton label="Settings" onClick={() => setSettingsOpen((o) => !o)}>
        <GearIcon />
      </IconButton>
    </>
  );
  const stopButton = (
    <IconButton label="Stop streaming" tone="danger" onClick={handleStop} disabled={status === 'connecting'}>
      <StopIcon />
    </IconButton>
  );

  // The room's stage under the broadcaster's topbar.
  // The preview <video> stays mounted (hidden) so its srcObject survives the
  // hop back; the own tile paints the same stream. No own-tile glass bar —
  // Stop / Settings / Stats are in the room's footer, Detach is in the
  // panel — and the footer also carries the layout modes (grid, fit, focus)
  // and What to show, whose None reads Preview only (R86).
  if (roomTarget) {
    const own =
      broadcastId && resumeTokenRef.current && !ownDetached
        ? {
            broadcastId,
            resumeTokenHex: resumeTokenRef.current,
            attachEpoch,
            preview: sourceStream,
            controls: null,
            onDetach: () => setOwnDetached(true),
          }
        : null;
    return (
      <div className={styles.root}>
        <video ref={videoRef} className={styles.preview} muted playsInline hidden />
        <RoomView
          target={roomTarget}
          grant={roomGrant}
          own={own}
          // The one name field: the hop's answer if there was one, else what
          // was typed in the panel (also the tile label), else the room view
          // asks / remembers as usual. A link's name, untouched, is asked.
          presetNickname={
            roomNickname !== undefined
              ? roomNickname
              : linkNick !== null && roomLabel.trim() === linkNick
                ? undefined
                : roomLabel.trim() || undefined
          }
          linkNickname={linkNick}
          header={topbar}
          footerActions={panelActions}
          footerExit={stopButton}
          onLeave={() => setRoomTarget(null)}
        />
        {showStats && (
          <BroadcasterStatsOverlay
            stats={stats}
            audioSupported={audioSupported}
            encoderInfo={encoderInfo}
            bitrateBps={(() => {
              const bytesRate = diagRef.current.rate((s) => s.bytesSent);
              return bytesRate == null ? null : bytesRate * 8;
            })()}
            onClose={() => setShowStats(false)}
            onCopy={copyDiagnostics}
            copied={statsCopied}
          />
        )}
        {settingsPanel}
        {showServerPicker && <ServerPickerPanel onClose={() => setShowServerPicker(false)} />}
      </div>
    );
  }

  // Reactive live notes, read from signals that already exist —
  // stats.audioState (from the pipeline) and the preview stream's
  // capture surface (UI-local, fully optional-chained so a teardown race or a
  // trackless test fake yields undefined → no hint, never a throw). Each fires
  // only where it is actionable and not previously dismissed.
  const displaySurface = sourceStream?.getVideoTracks?.()[0]?.getSettings?.().displaySurface;
  const audioNote = audioHintDismissed
    ? null
    : audioReactiveNote(stats?.audioState ?? 'off', audioSupported);
  const windowNote = windowHintDismissed ? null : captureSurfaceNote(displaySurface);

  // ── Live stage ──
  if (onStage) {
    // Mobile review F7: on a touch screen ⋮ is a bottom sheet without what
    // the bar under it already has.
    const menuSheet = touch;
    const allMenuItems: (MenuItem & { inBar?: boolean })[] = [
      { label: showStats ? 'Hide stats' : 'Stats', inBar: true, onSelect: () => setShowStats((v) => !v) },
      { label: isFullscreen ? 'Exit fullscreen' : 'Fullscreen', inBar: true, onSelect: () => toggleFullscreen() },
      { label: 'Settings…', inBar: true, onSelect: () => setSettingsOpen(true) },
      ...(broadcastId ? [{ label: 'Copy link', onSelect: handleCopy }] : []),
      {
        label: 'Terms of use',
        onSelect: () => window.open(`${window.location.origin}${window.location.pathname}#/terms`, '_blank', 'noopener'),
      },
      { label: 'Stop streaming', inBar: true, onSelect: handleStop },
    ];
    const menuItems: MenuItem[] = menuSheet ? allMenuItems.filter((it) => !it.inBar) : allMenuItems;
    return (
      <div className={styles.root} ref={stageRef}>
        <video ref={videoRef} className={styles.preview} muted playsInline />

        {topbar(null)}
        {/* The shared order on every stage view: stats · settings · ⋮ ·
            fullscreen · exit. */}
        <div
          className={[styles.actionbar, liveBarsVisible ? '' : styles.chromeHidden].join(' ')}
          data-testid="broadcaster-actions"
        >
          {panelActions}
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
              setMenu({ x: r.right, y: r.top - 6 });
            }}
          >
            <MoreIcon />
          </IconButton>
          <IconButton label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'} onClick={() => toggleFullscreen()}>
            {isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
          </IconButton>
          {stopButton}
        </div>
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

        {(audioNote || windowNote) && (
          <div className={styles.hints}>
            {audioNote && (
              <div className={styles.hint} role="status">
                <span>{audioNote.text}</span>
                <IconButton
                  label="Dismiss audio note"
                  className={styles.hintDismiss}
                  onClick={() => {
                    dismissHint(HINT_AUDIO_MISSING_KEY);
                    setAudioHintDismissed(true);
                  }}
                >
                  <CloseIcon />
                </IconButton>
              </div>
            )}
            {windowNote && (
              <div className={styles.hint} role="status">
                <span>{windowNote.text}</span>
                <IconButton
                  label="Dismiss window note"
                  className={styles.hintDismiss}
                  onClick={() => {
                    dismissHint(HINT_WINDOW_SHARE_KEY);
                    setWindowHintDismissed(true);
                  }}
                >
                  <CloseIcon />
                </IconButton>
              </div>
            )}
          </div>
        )}

        {showStats && (
          <BroadcasterStatsOverlay
            stats={stats}
            audioSupported={audioSupported}
            encoderInfo={encoderInfo}
            bitrateBps={(() => {
              const bytesRate = diagRef.current.rate((s) => s.bytesSent);
              return bytesRate == null ? null : bytesRate * 8;
            })()}
            onClose={() => setShowStats(false)}
            onCopy={copyDiagnostics}
            copied={statsCopied}
          />
        )}

        {copied && <Toast>Join link copied</Toast>}
        {settingsPanel}
        {roomPanel}
        {showServerPicker && <ServerPickerPanel onClose={() => setShowServerPicker(false)} />}
        <ServerIndicator />
      </div>
    );
  }

  // ── Pre-start ──
  return (
    <div className={styles.root}>
      <div className={styles.bg} aria-hidden="true" />
      <div className={styles.prestart}>
        <GlassPanel className={styles.card}>
          <div className={styles.brand}>gawk</div>
          <p className={styles.kicker}>broadcast</p>

          {status === 'error' ? (
            <>
              <h1 className={styles.title}>{errorWhileLive ? 'Your broadcast stopped' : 'Couldn’t start'}</h1>
              <p className={styles.errorText}>{error}</p>
              <Button onClick={beginStart}>Try again</Button>
            </>
          ) : status === 'connecting' || status === 'stopping' ? (
            <>
              <div className={styles.spinner} aria-hidden="true" />
              <p className={styles.cardText}>
                {status === 'connecting' ? 'Starting…' : 'Stopping…'}
              </p>
            </>
          ) : shareSupport === 'none' ? (
            <>
              <h1 className={styles.title}>{unsupportedCopy(navigator.userAgent).title}</h1>
              <p className={styles.cardText}>{unsupportedCopy(navigator.userAgent).body}</p>
              <Button className={styles.startBtn} onClick={sendPageToComputer}>
                Send this page to a computer
              </Button>
              {pageLinkCopied && (
                <p className={styles.note} role="status">
                  Link copied
                </p>
              )}
            </>
          ) : (
            <>
              <h1 className={styles.title}>Start a stream</h1>
              <p className={styles.cardText}>{touch ? PHONE_CARD_TEXT : DESKTOP_CARD_TEXT}</p>
              <Button className={styles.startBtn} onClick={beginStart}>
                <PlayIcon /> Start a stream
              </Button>
              {/* The anchor's own navigation is the launch: it carries the
                  click's activation (docs/69 D4). */}
              {handoffOffered && (
                <a href={handoffHref} className={styles.handoffOffer} onClick={() => setHandoffModal('opening')}>
                  <ScreenIcon /> Open in the desktop app
                </a>
              )}
              {/* Collapsed by default; toggling it touches nothing on the
                  start path. */}
              <div className={styles.tips}>
                <button
                  type="button"
                  className={styles.tipsSummary}
                  aria-expanded={tipsOpen}
                  aria-controls="sharing-tips"
                  onClick={() => setTipsOpen((o) => !o)}
                >
                  Sharing tips
                </button>
                <div
                  id="sharing-tips"
                  className={`${styles.tipsBody} ${tipsOpen ? styles.tipsBodyOpen : ''}`}
                >
                  {/* overflow-hidden inner: the grid row animates 0fr↔1fr and
                      clips the content during the transition. */}
                  <div className={styles.tipsInner}>
                    {touch ? (
                      PHONE_TIPS.map((tip) => (
                        <p key={tip} className={styles.tipText}>
                          {tip}
                        </p>
                      ))
                    ) : (
                      <>
                        <p className={styles.tipText}>{WHOLE_SCREEN_TIP}</p>
                        <TipLine copy={AUDIO_TIP[guidance]} />
                        <TipLine copy={NATIVE_TIP} />
                      </>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}

          {reclaimFailedNote && <p className={styles.note}>{reclaimFailedNote}</p>}
          {backgroundStopNote && (
            <p className={styles.note} role="status" data-testid="background-stop-note">
              {backgroundStopNote}
            </p>
          )}
          {pendingRoomChip}

          <div className={styles.cardFoot}>
            <Button variant="ghost" onClick={() => setSettingsOpen((o) => !o)}>
              <GearIcon /> Settings
            </Button>
            <Button variant="ghost" onClick={toggleRoomPanel}>
              <PeopleIcon /> Room
            </Button>
            <Button variant="ghost" onClick={() => (window.location.hash = HOME)}>
              <HomeIcon /> Home
            </Button>
          </div>
        </GlassPanel>
        {/* R33 (docs/83 §5.3 D): the way in to the OBS page, under the card
            and outside its glass, so the card stays as it is (U1). */}
        {obsWayIn && !running && <ObsWayIn serverUrl={resolvedServerUrl} />}
      </div>
      {settingsPanel}
      {roomPanel}

      {handoffModal && (
        <DesktopHandoffModal
          kind={handoffModal}
          href={handoffHref}
          auto={handoffAuto}
          appKnown={loadDesktopAppKnown()}
          onAutoChange={setAutoHandoff}
          onClose={() => setHandoffModal(null)}
        />
      )}

      {termsPrompt && (
        <TermsPromptModal onCancel={() => setTermsPrompt(false)} onAccept={acceptTermsAndContinue} />
      )}

      {showServerPicker && <ServerPickerPanel onClose={() => setShowServerPicker(false)} />}
      {/* Rendered before capture is granted or a secret entered, so the
          crafted-link warning shows before either. */}
      <ServerIndicator />

      {secretPrompt && (
        <PublishSecretModal
          note={secretPromptNote}
          draft={secretDraft}
          onDraftChange={setSecretDraft}
          onSubmit={submitSecret}
          onCancel={() => setSecretPrompt(false)}
        />
      )}
    </div>
  );
}

function renderAutoBadge(stats: BroadcastStats | null) {
  if (!stats || stats.autoRung == null) return null;
  if (stats.autoAtFloor) {
    return (
      <span className={`${styles.badge} ${styles.warnBadge}`}>
        Encoder can't keep up even at {selectionLabel(stats.autoRung)}
      </span>
    );
  }
  if (stats.autoRung !== 'native') {
    return (
      <span className={`${styles.badge} ${styles.autoBadge}`}>Auto · {selectionLabel(stats.autoRung)}</span>
    );
  }
  return null;
}
