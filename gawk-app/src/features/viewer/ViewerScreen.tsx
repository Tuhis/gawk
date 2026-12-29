import type { ViewerDeliveryMode } from '../../transport/resilient';
import { PortalHost, usePortalHost } from '../../ui/portalHost';
import type { StripeMode } from '../../transport/stripe';
import { useCallback, useEffect, useRef, useState } from 'react';
import styles from './viewer.module.css';
import { GlassPanel } from '../../ui/GlassPanel';
import { IconButton } from '../../ui/IconButton';
import { Button } from '../../ui/Button';
import {
  FullscreenExitIcon,
  FullscreenIcon,
  HomeIcon,
  LeaveIcon,
  MoreIcon,
  SpeakerIcon,
  StatsIcon,
} from '../../ui/Icons';
import { ContextMenu, type MenuItem } from '../../ui/ContextMenu';
import { VolumeControl } from '../../ui/VolumeControl';
import { Toast } from '../../ui/Toast';
import { AudienceChip, CodeChip, LiveBadge, type LiveState } from '../../ui/Chips';
import { allowCustomRelays } from '../../config';
import { StatsOverlay } from './StatsOverlay';
import { ViewerSettingsPanel } from './ViewerSettingsPanel';
import {
  PRESETS,
  RECONNECT_NOTE,
  ADVANCED_DEFAULTS,
  presetConfig,
  presetLabel,
  resolvePreset,
  type ParityChoice,
  type PlaybackConfig,
  type PresetId,
} from './playbackPresets';
import { STATS_HOTKEY } from '../../lib/hotkeys';
import { DiagnosticsBuffer } from '../../lib/diagnostics';
import type { FeatureGate, PresentationSurfaceStats } from '../../lib/featureGates';
import { MsePresenter } from './msePresentation';
import { useAutoHide } from '../../lib/useAutoHide';
import { useSlowConnectHint } from '../../lib/slowConnectHint';
import { useFlash } from '../../lib/useFlash';
import { useCompact } from '../../lib/useMediaMatch';
import { useTouch } from '../../lib/touch';
import { useStageGestures, zoomTransform } from '../../lib/stageGestures';
import { elementFullscreenAvailable, useFullscreen } from '../../lib/useFullscreen';
import { useHotkey } from '../../lib/useHotkey';
import { useEscape } from '../../lib/useEscape';
import { useWakeLock } from '../../lib/useWakeLock';
import { readStored, writeStored } from '../../lib/storage';
import { buildViewLink, canShareLinks, relayQuerySuffix, shareLinkOrCopy } from '../../lib/shareLink';
import { noteLeft } from '../../lib/leftNote';
import { useViewerConnection, type ViewerStatus } from './useViewerConnection';
import { isFullErrorKind } from './fullRefusal';
import type { ViewerEndReason, ViewerErrorKind } from '../../transport/viewer-session';
import type { PlayoutMode } from '../../transport/playout';
import type { ViewerStats } from '../../transport/viewer';
import { HOME } from '../../routing';
import { useServerUp } from './useServerUp';
import { ServerIndicator } from '../servers/ServerIndicator';
import { ServerPickerPanel } from '../servers/ServerPickerPanel';
import { enterStream } from '../pop/switch';
import { encodeReport, parseReportAck, relayTakesReports } from '../../transport/wire';
import { SafetySheet, type SafetySheetMode } from '../report/SafetySheet';
import { useBlockMatcher } from '../report/useBlockMatcher';
import { useBlockStore } from '../report/blockStore';
import { ContactLine } from '../report/Contact';
import {
  BLOCKED_STREAM_TITLE,
  BLOCK_STREAM_LABEL,
  REPORT_STREAM_LABEL,
  UNBLOCK_LABEL,
  streamName,
} from '../report/reportCopy';
import reportStyles from '../report/report.module.css';

const CONTROL_IDLE_MS = 3000;

// Per-browser viewer preferences. The playback preset is derived from these
// values and never stored itself, so a configuration that matches no preset
// simply reads "Custom".
//
// Playout: 'adaptive' by default. A stored 'fixed' (a removed mode) resolves
// to 'adaptive'; without a current value the legacy smoothing boolean decides,
// so an explicit live-edge choice ('0') is still honoured.
const PLAYOUT_MODE_KEY = 'gawk:playout-mode';
const LEGACY_SMOOTHED_KEY = 'gawk:smoothed-playout';
// Frame interpolation: on by default, a no-op where the pipeline can't do it.
const INTERPOLATION_KEY = 'gawk:interpolation';
// Delivery: live | resilient | deep. The legacy resilient boolean maps to
// 'resilient', never 'deep', so an old setting keeps the latency it had.
const DELIVERY_MODE_KEY = 'gawk:viewer-delivery';
const RESILIENT_MODE_KEY = 'gawk:resilient-mode';
// Parity can only be lowered from what the fleet serves; absent means 'auto'.
const PARITY_LEVEL_KEY = 'gawk:parity-level';
// Connection striping: 'auto' engages on the loss signature it detects.
const STRIPE_MODE_KEY = 'gawk:stripe-mode';

function loadStripeMode(): StripeMode {
  const v = readStored(STRIPE_MODE_KEY);
  return v === 'on' || v === 'off' ? v : 'auto';
}

function loadParityChoice(): ParityChoice {
  const v = readStored(PARITY_LEVEL_KEY);
  if (v === '0') return 0;
  if (v === '1') return 1;
  return 'auto';
}

function loadInterpolation(): boolean {
  return readStored(INTERPOLATION_KEY) !== '0';
}

function loadDeliveryMode(): ViewerDeliveryMode {
  const v = readStored(DELIVERY_MODE_KEY);
  if (v === 'live' || v === 'resilient' || v === 'deep') return v;
  return readStored(RESILIENT_MODE_KEY) === '1' ? 'resilient' : 'live';
}

function loadPlayoutMode(): PlayoutMode {
  const v = readStored(PLAYOUT_MODE_KEY);
  if (v === 'adaptive' || v === 'off') return v;
  if (v === 'fixed') return 'adaptive';
  return readStored(LEGACY_SMOOTHED_KEY) === '0' ? 'off' : 'adaptive';
}

// Error-card copy per failure kind. Deliberately decoupled from the raw
// transport error, which goes to the console instead (useViewerConnection
// logs it) — "Opening handshake failed." means nothing to a viewer. Caveat
// on 'unreachable': a WebTransportError hides the HTTP status, so "no such
// broadcast" and "relay full" (max subscribers) are indistinguishable
// client-side — this copy hedges toward the common case and is knowingly
// misleading on a full relay. A relay that is down is told apart by asking
// it (useServerUp).
function errorCardCopy(
  kind: ViewerErrorKind | 'server-unreachable',
  broadcastId: string,
  codec: string | null,
): { title: string; body: string } {
  switch (kind) {
    case 'unreachable':
      return {
        title: 'Streamer offline',
        body: `No one is streaming at “${broadcastId}” right now. Check that the code is right, or try again once the streamer is live.`,
      };
    case 'server-unreachable':
      return {
        title: 'Can’t reach the server',
        body: 'The stream server didn’t answer, so we can’t tell whether the stream is live. Check your connection and try again in a moment.',
      };
    case 'lost':
      return {
        title: 'Lost the stream',
        body: 'The stream stopped and we couldn’t reconnect. The streamer may have gone offline — try again in a moment.',
      };
    // BUGS.md fix 2026-11-06: the relay says "full" with a close code
    // (4018 / 4019), so these never hedge toward "offline". The session is
    // still retrying while they show.
    case 'broadcast-full':
      return {
        title: 'This stream is full',
        body: `“${broadcastId}” is live, but it has all the viewers it can take. Keep this page open and we’ll keep trying to get you in.`,
      };
    case 'relay-full':
      return {
        title: 'The stream server is full',
        body: 'The stream server can’t take any more viewers right now. Keep this page open and we’ll keep trying to get you in.',
      };
    case 'unplayable':
      return {
        title: 'Can’t play this stream',
        body: `Your browser can’t decode this stream’s video format${codec ? ` (codec ${codec})` : ''}. Try a different browser — Chrome works best.`,
      };
  }
}

// End-card copy. A moderator kill (close code 4006) is deliberately NOT the
// generic ending: it has its own code so viewers of a broadcast the operator
// took down are told that, rather than being left to assume the streamer
// stopped. No retry affordance either — the ID is banned for at least the
// kill cooldown.
function endCardCopy(reason: ViewerEndReason): { title: string; body: string } {
  switch (reason) {
    case 'moderated':
      return {
        title: 'Stream ended by a moderator',
        body: 'A moderator ended this stream.',
      };
    case 'normal':
      return { title: 'Stream ended', body: 'The stream is over.' };
    // docs/79 D8: the session is still dialling the code, and the card must
    // say so, or the viewer closes a tab that would have resumed.
    case 'stopped':
      return {
        title: 'Stream ended',
        body: 'The streamer stopped. Keep this page open and the stream comes back if they start again on this code.',
      };
  }
}

const LIVE_STATE: Record<ViewerStatus, LiveState> = {
  connecting: 'connecting',
  watching: 'live',
  reconnecting: 'reconnecting',
  ended: 'ended',
  error: 'error',
};

// R100 (docs/103 D18, OD14): a stream this browser blocked shows a card with
// Unblock instead of playing; nothing is dialled until it is unblocked.
export function ViewerScreen({ broadcastId }: { broadcastId: string }) {
  const blocks = useBlockMatcher(null);
  const unblockStream = useBlockStore((s) => s.unblockStream);
  if (blocks.stream(broadcastId)) {
    return (
      <div className={reportStyles.blockedScreen} data-testid="blocked-stream">
        <GlassPanel className={reportStyles.blockedCard}>
          <h1 className={reportStyles.title}>{BLOCKED_STREAM_TITLE}</h1>
          <div className={reportStyles.actions}>
            <Button variant="secondary" onClick={() => (window.location.hash = HOME)}>
              <HomeIcon /> Home
            </Button>
            <Button onClick={() => unblockStream(blocks.server, broadcastId)}>{UNBLOCK_LABEL}</Button>
          </div>
          <ContactLine className={reportStyles.contact} />
        </GlassPanel>
      </div>
    );
  }
  return <ViewerPlayer broadcastId={broadcastId} />;
}

// The cinematic viewer: the decoded stream fills the viewport (letterboxed,
// never cropped); controls auto-hide; a stats overlay opens from a hotkey and
// the right-click menu.
function ViewerPlayer({ broadcastId }: { broadcastId: string }) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  // The root is the menus' portal host: it is what goes fullscreen.
  const [rootEl, attachRoot] = usePortalHost(rootRef);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Lowest latency runs playout 'off' (live edge); every other preset paces
  // presentation adaptively.
  const [playoutMode, setPlayoutModeState] = useState<PlayoutMode>(loadPlayoutMode);

  // Picking a server reconnects: useViewerConnection depends on the store's
  // resolved serverUrl.
  const [showServerPicker, setShowServerPicker] = useState(false);
  const setPlayoutMode = useCallback((next: PlayoutMode) => {
    writeStored(PLAYOUT_MODE_KEY, next);
    setPlayoutModeState(next);
  }, []);

  const [interpolation, setInterpolation] = useState(loadInterpolation);
  const chooseInterpolation = useCallback((next: boolean) => {
    writeStored(INTERPOLATION_KEY, next ? '1' : '0');
    setInterpolation(next);
  }, []);

  // Delivery and parity are negotiated at subscribe time, so changing either
  // re-runs the connection effect: a visible, deliberate reconnect.
  const [deliveryMode, setDeliveryMode] = useState(loadDeliveryMode);
  const chooseDeliveryMode = useCallback((next: ViewerDeliveryMode) => {
    writeStored(DELIVERY_MODE_KEY, next);
    setDeliveryMode(next);
  }, []);

  const [parityChoice, setParityChoice] = useState(loadParityChoice);
  const chooseParity = useCallback((next: ParityChoice) => {
    writeStored(PARITY_LEVEL_KEY, next === 'auto' ? null : String(next));
    setParityChoice(next);
  }, []);

  // Striping flips live without a reconnect, so this value must stay out of
  // the session effect's deps.
  const [stripeMode, setStripeModeState] = useState(loadStripeMode);
  const chooseStripeMode = useCallback((next: StripeMode) => {
    writeStored(STRIPE_MODE_KEY, next === 'auto' ? null : next);
    setStripeModeState(next);
  }, []);

  // The five stored values as one configuration, and the preset it resolves
  // to — `null` meaning Custom, which is a state you
  // land in rather than an option anyone picks.
  const playbackConfig: PlaybackConfig = {
    delivery: deliveryMode,
    playout: playoutMode,
    parity: parityChoice,
    striping: stripeMode,
    interpolation,
  };
  const currentPreset = resolvePreset(playbackConfig);

  // A preset is a *complete* configuration, so applying one also returns the
  // advanced knobs to their defaults. The alternative — sticky,
  // orthogonal advanced values — makes the pill label lie ("Balanced" while
  // striping is forced off). The cost (a deliberate advanced choice is lost on
  // a preset switch) is accepted, bounded, and made visible beforehand by the
  // panel's "· N changed" marker.
  const applyPreset = useCallback(
    (id: PresetId) => {
      const next = presetConfig(id);
      chooseDeliveryMode(next.delivery);
      setPlayoutMode(next.playout);
      chooseParity(next.parity);
      chooseStripeMode(next.striping);
      chooseInterpolation(next.interpolation);
    },
    [chooseDeliveryMode, setPlayoutMode, chooseParity, chooseStripeMode, chooseInterpolation],
  );

  // Advanced only — deliberately leaves delivery and pacing alone, so a viewer
  // can undo an experiment without losing the preset they chose.
  const resetAdvanced = useCallback(() => {
    chooseParity(ADVANCED_DEFAULTS.parity);
    chooseStripeMode(ADVANCED_DEFAULTS.striping);
    chooseInterpolation(ADVANCED_DEFAULTS.interpolation);
  }, [chooseParity, chooseStripeMode, chooseInterpolation]);

  const [showSettings, setShowSettings] = useState(false);

  // The device gate: absence of the Element Fullscreen API (effectively an
  // iPhone signature). On non-gated devices none of the native-video path
  // activates: no tee flag, no video element, plain element fullscreen.
  // Sampled once per mount.
  const [gated] = useState(() => !elementFullscreenAvailable());

  // R74 (docs/76 item 43.6, OD18): an opt-out holds for the stream this screen
  // shows. Declared before the connection, so it runs before the first dial.
  useEffect(() => enterStream(`viewer:${broadcastId}`), [broadcastId]);

  // The connection (worker-offloaded when supported, main-thread otherwise)
  // owns decode + render and reports back only view state — no VideoFrame ever
  // reaches this component.
  const {
    status: connectionStatus,
    stats,
    codec,
    errorKind,
    errorFatal,
    endReason,
    stageStale,
    retryNote,
    telemetrySessionId,
    presentation,
    audio,
    relayIdentity,
    sendReport,
  } = useViewerConnection(
    broadcastId,
    canvasRef,
    playoutMode,
    interpolation,
    gated,
    deliveryMode,
    parityChoice === 'auto' ? undefined : parityChoice,
    stripeMode,
  );
  // The browser hides why a connect failed, so ask the relay whether it is
  // there before blaming the streamer or the code. Until it answers (one
  // handshake, 4 s at most) the page is still connecting. A kind-less error
  // only happens on a drop before we ever connected ('ended' while
  // 'connecting'): read it as the stream being unreachable.
  const unreachable = connectionStatus === 'error' && (errorKind ?? 'unreachable') === 'unreachable';
  const serverUp = useServerUp(unreachable);
  const status: ViewerStatus = unreachable && serverUp === null ? 'connecting' : connectionStatus;

  // R100: the Report or Block sheet, while open.
  const [safetySheet, setSafetySheet] = useState<SafetySheetMode | null>(null);
  const safetyBlocks = useBlockMatcher(null);
  const sendStreamReport = useCallback(
    async (category: number, note: string): Promise<boolean> => {
      const reply = await sendReport(encodeReport({ category, note }));
      if (reply === null) return false;
      try {
        parseReportAck(reply);
        return true;
      } catch {
        return false;
      }
    },
    [sendReport],
  );

  const [showStats, setShowStats] = useState(false);
  // Esc closes the stats card, as every panel (F9).
  useEscape(showStats, () => setShowStats(false));
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    anchor?: 'top-left' | 'bottom-right';
  } | null>(null);
  const [copied, flashCopied] = useFlash(1800);
  const [statsCopied, flashStatsCopied] = useFlash(1800);
  // The preset popover, anchored to the control-bar pill. Its own
  // state (not the "⋮" menu's) so the two can never be open at once.
  const [presetMenu, setPresetMenu] = useState<{ x: number; y: number } | null>(null);
  const presetButtonRef = useRef<HTMLButtonElement | null>(null);

  // A right-click is the one gesture a touch device doesn't have, so the
  // control-bar button opens the same menu for every pointer type — and
  // dismisses it, which is why the menu needs the button as its anchor (see
  // ContextMenu's `anchorRef`).
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);

  const { probe: mseProbe, audioProbe: mseAudioProbe, arm: armMux, setSegmentSink } = presentation;
  // True once the muxed audio track is what the native player will output — which is when the inline sink must go quiet and
  // the hidden element must be audible.
  const nativeAudio = mseAudioProbe?.supported === true;
  const audioMimeRef = useRef<string | null>(null);
  audioMimeRef.current = mseAudioProbe?.mime ?? null;
  const deliveryModeRef = useRef(deliveryMode);
  deliveryModeRef.current = deliveryMode;

  // The main-thread presenter — MMS + SourceBuffer behind the hidden <video>. One per screen, created lazily on the gated
  // path only; survives re-renders in a ref (its cached init segment is what
  // lets a remounted video element re-prime without a worker round-trip).
  const presenterRef = useRef<MsePresenter | null>(null);
  const [armed, setArmed] = useState(false);

  // Pre-arm at `watching`, not lazily on the fullscreen tap —
  // webkitEnterFullscreen must run synchronously inside the gesture on a
  // video that already has media, and the MMS arm chain (mux → transfer →
  // append → metadata) is async.
  useEffect(() => {
    if (!gated || status !== 'watching' || mseProbe?.supported !== true) return;
    if (!presenterRef.current) {
      presenterRef.current = new MsePresenter();
      // The audio verdict can land first; the effect below only reaches a
      // presenter that already exists.
      presenterRef.current.setExpectedAudioMime(audioMimeRef.current);
      presenterRef.current.setDeliveryMode(deliveryModeRef.current);
    }
    const presenter = presenterRef.current;
    setSegmentSink((seg) => {
      presenter.pushSegment(
        seg.kind === 'init'
          ? { kind: 'init', track: seg.track, mime: seg.mime, data: new Uint8Array(seg.data) }
          : {
              kind: 'media',
              track: seg.track,
              keyframe: seg.keyframe,
              timeS: seg.timeS,
              data: new Uint8Array(seg.data),
            },
      );
    });
    armMux();
    setArmed(true);
    // Deliberately no cleanup that unregisters the sink. The worker muxer emits its init segment exactly once per session and
    // survives reconnects, while this effect re-runs whenever `status` leaves
    // 'watching' — so clearing the sink here opens a window in which that one
    // init can be posted with nobody to receive it, after which the presenter
    // drops every media segment for want of it, for the rest of the session,
    // with no error anywhere. The sink is cleared with the presenter instead,
    // on unmount.
  }, [gated, status, mseProbe, armMux, setSegmentSink]);

  // Hand the presenter the audio mime the moment the tier is known — both
  // SourceBuffers must be created before the first init segment is appended,
  // so this cannot wait for the first audio segment.
  useEffect(() => {
    presenterRef.current?.setExpectedAudioMime(mseAudioProbe?.mime ?? null);
  }, [mseAudioProbe]);

  // The live-edge cushion follows the delivery mode (liveEdge.ts): created
  // presenters take it above, existing ones on change.
  useEffect(() => {
    presenterRef.current?.setDeliveryMode(deliveryMode);
  }, [deliveryMode]);

  // Presenter teardown on real unmount. (On StrictMode's synchronous initial
  // cleanup→remount nothing exists yet — arming starts at `watching` — so a
  // plain cleanup is safe here.)
  useEffect(() => {
    return () => {
      setSegmentSink(null);
      presenterRef.current?.dispose();
      presenterRef.current = null;
    };
  }, [setSegmentSink]);

  // The hidden presentation <video>, rendered only on gated devices once
  // armed. State (not a ref) so the effects and useFullscreen re-run when it
  // mounts. Attached to the presenter's MediaSource; kept loaded-but-paused
  // near live until the in-gesture play, so there is no continuous dual
  // decode while inline.
  const [presentationVideo, setPresentationVideo] = useState<HTMLVideoElement | null>(null);
  useEffect(() => {
    const video = presentationVideo;
    const presenter = presenterRef.current;
    if (!video || !presenter) return;
    presenter.attach(video);
    return () => presenter.detach();
  }, [presentationVideo, armed]);

  // Count frames the element actually presents (rVFC): it is what separates
  // "segments appended" from "the element presents them".
  // A ref, not state — sampled into presentationSurface on each stats render.
  const elementFramesRef = useRef<number | null>(null);
  useEffect(() => {
    const video = presentationVideo as
      | (HTMLVideoElement & {
          requestVideoFrameCallback?: (cb: () => void) => number;
          cancelVideoFrameCallback?: (handle: number) => void;
        })
      | null;
    if (!video || typeof video.requestVideoFrameCallback !== 'function') return;
    elementFramesRef.current = 0;
    let live = true;
    let handle = 0;
    const onFrame = () => {
      if (!live) return;
      elementFramesRef.current = (elementFramesRef.current ?? 0) + 1;
      handle = video.requestVideoFrameCallback!(onFrame);
    };
    handle = video.requestVideoFrameCallback(onFrame);
    return () => {
      live = false;
      video.cancelVideoFrameCallback?.(handle);
    };
  }, [presentationVideo]);

  // The audio handoff. Only one output may be
  // audible at a time — the inline AudioWorklet sink (paced to the inline canvas)
  // and the native player (paced by its own MSE playhead) are independently
  // clocked, so both at once is an echo, not stereo. Video-only muxing (probe
  // refused, or a broadcast without audio) leaves the inline sink alone: the
  // native player is then silent by construction, and suppressing it would make
  // fullscreen mute.
  const suppressAudio = audio.setSuppressed;
  const onNativeEnter = useCallback(() => {
    if (nativeAudio) suppressAudio(true);
  }, [nativeAudio, suppressAudio]);
  const onNativeExit = useCallback(() => {
    suppressAudio(false);
  }, [suppressAudio]);
  const {
    isFullscreen,
    tier,
    toggle: toggleFullscreen,
    stallRecoveries,
  } = useFullscreen(
    rootRef,
    presentationVideo,
    {
      onNativeEnter,
      onNativeExit,
      // The decoded frame's own shape (review round 1 on #924): a phone's
      // portrait stream stays upright; no frame yet, no lock.
      orientation: () =>
        stats?.frameWidth && stats.frameHeight ? (stats.frameWidth >= stats.frameHeight ? 'landscape' : 'portrait') : null,
    },
    deliveryMode,
  );

  // The native player has no access to the viewer's volume slider, so mirror it
  // onto the element. (Mute rides the declarative `muted` prop below.)
  useEffect(() => {
    if (!presentationVideo) return;
    try {
      presentationVideo.volume = audio.volume;
    } catch {
      // volume is best-effort — iOS honors the hardware switch regardless
    }
  }, [presentationVideo, audio.volume]);

  // The Feature Gates readout — derived state, rendered on every viewer.
  // NativeVideoFullscreen is active ⇔ probe passed AND the MMS surface is
  // armed and healthy — i.e. the native path would actually be used on the
  // next tap.
  const presenterStats = presenterRef.current?.getStats() ?? null;
  const surfaceHealthy = armed && presenterStats?.failed !== true;
  const featureGates: FeatureGate[] = [
    {
      name: 'NativeVideoFullscreen',
      active: gated && mseProbe?.supported === true && surfaceHealthy,
      detail: !gated
        ? 'element fullscreen available'
        : mseProbe == null
          ? 'probing'
          : !mseProbe.supported
            ? `${mseProbe.reason} → pseudo`
            : presenterStats?.failed
              ? 'MSE surface failed → pseudo'
              : armed
                ? 'armed'
                : 'arming',
    },
    // Whether this browser gave us a receive queue deep enough to hold a
    // frame's burst. Three states have to stay apart, because the failure is
    // silent — a browser that accepts the assignment and ignores it is
    // indistinguishable from success at the call site — and an unreported
    // buffer reads *unknown*, never green: an absence of evidence is not
    // health.
    {
      name: 'DatagramReceiveBuffer',
      // Green ONLY when the write landed on the attribute the spec makes the
      // drop threshold. Writing the legacy attribute succeeds
      // and reads back on Firefox while dropping continues unchanged, so
      // `applied` alone would keep saying "fixed" about a fix that isn't.
      active: stats?.datagramBuffer?.applied === true && stats.datagramBuffer.governsDrops,
      detail: ((b) =>
        b == null
          ? 'unknown'
          : b.property == null
            ? 'unsupported → browser default'
            : !b.applied
              ? `requested ${b.requested}, browser kept ${b.effective}`
              : b.governsDrops
                ? `${b.effective} datagrams (was ${b.defaultDepth})`
                : `set ${b.effective} on ${b.property} (was ${b.defaultDepth}), which does not govern drops`)(
        stats?.datagramBuffer,
      ),
    },
  ];
  // The element's buffered window — span, and how far the playhead trails the
  // buffered live edge (the fullscreen half of the live-edge delta).
  let bufferedMs: number | null = null;
  let bufferedAheadMs: number | null = null;
  let bufferedRanges: number | null = null;
  if (presentationVideo) {
    try {
      const b = presentationVideo.buffered;
      bufferedRanges = b.length;
      if (b.length > 0) {
        bufferedMs = (b.end(b.length - 1) - b.start(0)) * 1000;
        bufferedAheadMs = (b.end(b.length - 1) - presentationVideo.currentTime) * 1000;
      }
    } catch {
      // buffered access quirks are diagnostics-only
    }
  }
  const presentationSurface: PresentationSurfaceStats = {
    tier,
    armed,
    muxInitSegments: stats?.presentationMux?.initSegments ?? 0,
    muxMediaSegments: stats?.presentationMux?.mediaSegments ?? 0,
    muxErrors: stats?.presentationMux?.errors ?? 0,
    segmentsAppended: presenterStats?.segmentsAppended ?? 0,
    appendErrors: presenterStats?.appendErrors ?? 0,
    segmentsReceived: presenterStats?.received ?? 0,
    segmentsQueued: presenterStats?.queued ?? 0,
    segmentsDroppedNoInit: presenterStats?.droppedNoInit ?? 0,
    segmentsDroppedOverflow: presenterStats?.droppedOverflow ?? 0,
    discontinuitiesHealed: presenterStats?.discontinuities ?? 0,
    mmsStreaming: presenterStats?.streaming ?? null,
    lastAppendError: presenterStats?.lastError ?? null,
    liveDuration: presenterStats?.sourceOpen ? presenterStats.liveDuration : null,
    // The audio verdict, resolved: no audio in the stream reads 'none', a passing
    // probe 'muxed', and a refusal carries its reason (e.g. 'unsupported:
    // audio/mp4; codecs="opus"') — which is the row that says whether iOS took
    // Opus in MP4 at all.
    audioMode:
      mseAudioProbe == null
        ? stats?.audioCodec == null
          ? 'none'
          : 'probing'
        : mseAudioProbe.supported
          ? `muxed as ${mseAudioProbe.codec}`
          : mseAudioProbe.reason,
    audioTranscode: stats?.presentationMux?.audioTranscode
      ? stats.presentationMux.audioTranscode +
        (stats.presentationMux.audioTranscodeDetail
          ? ` (${stats.presentationMux.audioTranscodeDetail})`
          : '')
      : null,
    audioSegmentsAppended: presenterStats?.audioSegmentsAppended ?? 0,
    audioTrackActive: presenterStats?.audioTrack ?? false,
    // The end of the chain: a SourceBuffer that exists and has taken bytes
    // still yields 0 tracks if the demuxer rejected them.
    elementAudioTracks:
      (presentationVideo as (HTMLVideoElement & { audioTracks?: { length: number } }) | null)
        ?.audioTracks?.length ?? null,
    muxAudioSegments: stats?.presentationMux?.audioSegments ?? 0,
    muxAudioHoles: stats?.presentationMux?.audioHoles ?? 0,
    bufferedMs,
    bufferedAheadMs,
    bufferedRanges,
    bufferedBytes: presenterStats?.bufferedBytes ?? 0,
    prunedBytes: presenterStats?.prunedBytes ?? 0,
    elementReadyState: presentationVideo?.readyState ?? null,
    elementPaused: presentationVideo?.paused ?? null,
    elementWidth: presentationVideo?.videoWidth ?? null,
    elementHeight: presentationVideo?.videoHeight ?? null,
    elementFrames: elementFramesRef.current,
    ...((w) => ({
      stallRecoveries: w?.recoveries ?? 0,
      stallRecoverySeeks: w?.seeks ?? 0,
      stallRecoveryPlayErrors: w?.playErrors ?? 0,
      lastStallCause: w?.lastCause ?? null,
    }))(stallRecoveries()),
  };

  // Rolling stat-sample window backing "Copy diagnostics" and the derived
  // receive bitrate. A ref, not state — it must not cause renders. The gates
  // and the presentation surface ride along into the diagnostics JSON.
  const diagRef = useRef(new DiagnosticsBuffer<ViewerStats>());
  // Keyed on stats alone: the gate fields are derived fresh every render, and
  // a sample should land per pipeline stats tick, not per gate-state change.
  const gatesRef = useRef({ featureGates, presentationSurface });
  gatesRef.current = { featureGates, presentationSurface };
  useEffect(() => {
    if (stats) diagRef.current.push({ ...stats, ...gatesRef.current });
  }, [stats]);

  const leave = useCallback(() => {
    window.location.hash = HOME;
  }, []);
  // The footer's and the menu's Leave (mobile review F8): the landing page
  // offers the way back. The cards' Home after an end does not.
  const leaveStream = useCallback(() => {
    noteLeft({ kind: 'stream', code: broadcastId, href: `#/view/${broadcastId}${relayQuerySuffix()}` });
    window.location.hash = HOME;
  }, [broadcastId]);

  const copyLink = useCallback(() => {
    const link = buildViewLink(broadcastId);
    void navigator.clipboard?.writeText(link).then(flashCopied);
  }, [broadcastId, flashCopied]);

  const copyDiagnostics = useCallback(() => {
    // The full 24-hex id travels here, where the overlay row shows only
    // its first 8 — a pasted blob is what turns "my stream is stuttering" into
    // a `diagnose(sessionId)` call. The token it derives from does not travel,
    // and must not: this blob gets pasted into chats.
    const json = diagRef.current.build({
      surface: 'viewer',
      broadcastId,
      codec,
      telemetrySessionId,
    });
    void navigator.clipboard?.writeText(json).then(flashStatsCopied);
  }, [broadcastId, codec, telemetrySessionId, flashStatsCopied]);

  useHotkey(STATS_HOTKEY, () => setShowStats((s) => !s));
  useHotkey({ key: 'f' }, () => toggleFullscreen());

  // A capacity refusal (4018/4019) shows its card while the session retries.
  const full = status === 'reconnecting' && isFullErrorKind(errorKind);
  const errorCopy =
    status === 'error' || full
      ? errorCardCopy(unreachable && !serverUp ? 'server-unreachable' : (errorKind ?? 'unreachable'), broadcastId, codec)
      : null;
  const slowHint = useSlowConnectHint(status === 'connecting', status === 'error');
  const endCopy = status === 'ended' ? endCardCopy(endReason) : null;

  // Keep the display awake while a stream is on screen. The viewer paints a
  // canvas, never a playing <video>, so nothing tells the OS that anything is
  // being watched and it dims/sleeps the screen on its normal idle timer —
  // fullscreen included. Held through 'reconnecting' too: a blip is still
  // someone sitting there watching, and dropping the lock for it would restart
  // the idle countdown.
  useWakeLock(status === 'watching' || status === 'reconnecting');

  // The phone's controls: a narrow window, or a phone on its side (mobile
  // review F4).
  const narrow = useCompact();
  const touch = useTouch();
  const [volumeOpen, setVolumeOpen] = useState(false);
  const anyOverlayOpen = !!menu || !!presetMenu || showSettings || volumeOpen;
  const controlsVisible = useAutoHide(CONTROL_IDLE_MS, status === 'watching' && !anyOverlayOpen, { tapToHide: touch });
  // Mobile review F2: double tap for fullscreen, pinch to zoom on a phone.
  const gestures = useStageGestures({
    onDoubleTap: () => toggleFullscreen(),
    stageRef: rootRef,
    zoomable: touch && status === 'watching',
  });
  // Mobile review F9: the code chip shares on a phone.
  const shareable = touch && canShareLinks();
  const shareLink = useCallback(
    () => shareLinkOrCopy({ url: buildViewLink(broadcastId), text: `Watch ${broadcastId} on gawk` }, copyLink),
    [broadcastId, copyLink],
  );
  // Mobile review F7: on a touch phone ⋮ is a bottom sheet, and leaves out
  // what the footer under it already holds.
  const menuSheet = touch && narrow;
  const showControls = controlsVisible || status !== 'watching' || showStats || anyOverlayOpen;

  // The preset popover is the *same* ContextMenu the "⋮" button opens, so
  // there is one menu implementation to build, test and describe, and the
  // pill inherits the anchorRef dismissal rule for free.
  const presetItems: MenuItem[] = [
    ...PRESETS.map((preset) => ({
      label: preset.label,
      checked: currentPreset === preset.id,
      // Delivery and parity re-dial (they are negotiated at subscribe time,
      // and a preset resets parity); pacing, striping and interpolation
      // cross into the live pipeline. So the step between Lowest latency and
      // Balanced is silent unless parity was changed.
      note:
        preset.delivery !== deliveryMode || parityChoice !== 'auto'
          ? `${preset.sub} ${RECONNECT_NOTE}`
          : preset.sub,
      onSelect: () => applyPreset(preset.id),
    })),
    // Custom is never offered on a clean install: it renders only while it is
    // what you already are, checked and inert.
    ...(currentPreset === null
      ? [
          {
            label: presetLabel(null),
            checked: true,
            disabled: true,
            reason: 'Your advanced settings don’t match a preset.',
            onSelect: () => {},
          },
        ]
      : []),
    { label: 'More settings…', onSelect: () => setShowSettings(true) },
  ];

  // Actions only. Tuning lives in the preset pill and the settings panel, so
  // someone opening the menu to mute a stream doesn't read past knobs that
  // already ship with the right default for the average viewer.
  // On a touch phone's sheet the entries the footer already holds (stats,
  // fullscreen, mute, leave) are left out (F7).
  const menuItems: MenuItem[] = [
    ...(menuSheet
      ? []
      : [
          { label: showStats ? 'Hide stats' : 'Stats', onSelect: () => setShowStats((s) => !s) },
          { label: isFullscreen ? 'Exit fullscreen' : 'Fullscreen', onSelect: () => toggleFullscreen() },
        ]),
    // Audio entries appear only when the stream actually carries audio.
    ...(audio.present && !menuSheet
      ? [
          {
            label: audio.muted ? 'Unmute' : 'Mute',
            onSelect: () => audio.setMuted(!audio.muted),
          },
        ]
      : []),
    // F16 (UX audit): a phone's footer keeps no quality pill, as in a room;
    // ⋮ opens the same preset menu instead.
    ...(narrow
      ? [
          {
            label: 'Quality…',
            note: presetLabel(currentPreset),
            onSelect: () => {
              const r = menuButtonRef.current?.getBoundingClientRect();
              if (r) setPresetMenu({ x: r.right, y: r.top - 6 });
            },
          },
        ]
      : []),
    { label: 'Settings…', onSelect: () => setShowSettings(true) },
    { label: 'Copy link', onSelect: copyLink },
    // R100 (docs/103 §5.4, §5.6): Report only where this session's relay
    // takes reports (D19); Block everywhere.
    ...(relayTakesReports(relayIdentity) ? [{ label: REPORT_STREAM_LABEL, onSelect: () => setSafetySheet('report') }] : []),
    { label: BLOCK_STREAM_LABEL, onSelect: () => setSafetySheet('block') },
    ...(allowCustomRelays()
      ? [{ label: 'Server…', onSelect: () => setShowServerPicker(true) }]
      : []),
    // Opens in a new tab so reading the terms never tears down the live
    // stream (a hash change would unmount the viewer).
    {
      label: 'Terms of use',
      onSelect: () =>
        window.open(
          `${window.location.origin}${window.location.pathname}#/terms`,
          '_blank',
          'noopener',
        ),
    },
    ...(menuSheet ? [] : [{ label: 'Leave', onSelect: leaveStream }]),
  ];


  return (
    <PortalHost value={rootEl}>
    <div
      ref={attachRoot}
      className={[
        styles.root,
        isFullscreen && tier === 'pseudo' ? styles.pseudoFullscreen : '',
      ].join(' ')}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
      data-testid="viewer-stage"
      {...gestures.handlers}
    >
      {/* Hidden, not cleared, after a broadcaster's Stop (docs/79 D7): the
          worker owns the OffscreenCanvas, and the restarted stream's first
          frame replaces the stale one before it is shown again. Visibility,
          not display, so the canvas keeps its layout and the worker draws on. */}
      <canvas
        ref={canvasRef}
        className={styles.canvas}
        style={{
          ...(stageStale ? { visibility: 'hidden' as const } : {}),
          transform: zoomTransform(gestures.zoom),
        }}
      />

      {/* The hidden native-fullscreen surface — exists only on gated devices
          once armed AND while the probe still passes: a mid-view codec
          change to a VP broadcast flips the probe false, and keeping the
          ready video mounted would let the next tap native-present stale
          frozen content instead of falling to pseudo. Hidden by
          size/position, never display:none (that breaks
          webkitEnterFullscreen). Loaded but NOT autoplaying: the video sits
          paused near live until the in-gesture play. */}
      {gated && armed && mseProbe?.supported === true && (
        <video
          ref={setPresentationVideo}
          className={styles.presentationVideo}
          playsInline
          // Muted unless the muxed audio track is what the native
          // player will output — declarative so React owns it, and correct before
          // the tap because both inputs are known in advance (an unmuted element
          // is silent anyway while it sits paused inline).
          muted={!nativeAudio || audio.muted}
          aria-hidden="true"
        />
      )}

      {showServerPicker && <ServerPickerPanel onClose={() => setShowServerPicker(false)} />}

      {/* Renders only when this session is not on the deployment's own
          relay (or a link's relay was quietly ignored). */}
      <ServerIndicator />

      {(status === 'connecting' || status === 'ended' || status === 'error' || full) && (
        <div className={styles.center}>
          <GlassPanel className={styles.card}>
            {status === 'connecting' && (
              <>
                <div className={styles.spinner} aria-hidden="true" />
                <p className={styles.cardText}>Connecting to {broadcastId}…</p>
                {slowHint && (
                  <p className={styles.cardText} role="status">
                    {slowHint}
                  </p>
                )}
              </>
            )}
            {status === 'ended' && endCopy && (
              <>
                <h2 className={styles.cardTitle}>{endCopy.title}</h2>
                <p className={styles.cardText}>{endCopy.body}</p>
                <Button onClick={leave}>Home</Button>
              </>
            )}
            {(status === 'error' || full) && errorCopy && (
              <>
                <h2 className={styles.cardTitle}>{errorCopy.title}</h2>
                <p className={styles.cardText}>{errorCopy.body}</p>
                {slowHint && <p className={styles.cardText}>{slowHint}</p>}
                <div className={styles.cardActions}>
                  {/* Retry is pointless for an unplayable codec — reloading in
                      the same browser fails identically — and for a full
                      stream, which is already retrying by itself. */}
                  {!errorFatal && !full && (
                    <Button variant="secondary" onClick={() => window.location.reload()}>
                      Retry
                    </Button>
                  )}
                  <Button onClick={leave}>Home</Button>
                </div>
              </>
            )}
          </GlassPanel>
        </div>
      )}

      {status === 'reconnecting' && retryNote && (
        <div className={styles.topPill}>
          <span className={styles.pulse} aria-hidden="true" />
          {retryNote}
        </div>
      )}

      {showStats && (
        <StatsOverlay
          stats={stats}
          codec={codec}
          bitrateBps={(() => {
            // Self-counted video bytes (datagrams + keyframe streams) — the
            // getStats()-based connection counter is null in every current
            // browser.
            const bytesRate = diagRef.current.rate((s) => s.videoBytesReceived);
            return bytesRate == null ? null : bytesRate * 8;
          })()}
          featureGates={featureGates}
          // The tee/element diagnostics section, on gated devices only.
          presentationSurface={gated ? presentationSurface : undefined}
          telemetrySessionId={telemetrySessionId}
          onClose={() => setShowStats(false)}
          onCopy={copyDiagnostics}
          copied={statsCopied}
        />
      )}

      {/* The browser is holding audio for a gesture (strict autoplay
          settings; the norm on iOS). Tapping resumes the context — the
          pipeline never paused. */}
      {audio.present && audio.needsGesture && status === 'watching' && (
        <button className={styles.unmutePrompt} onClick={audio.resume}>
          <SpeakerIcon /> Tap for sound
        </button>
      )}

      {copied && <Toast>Link copied</Toast>}

      {/* Top says what it is, bottom is what you do — the room's and the
          broadcaster's split: the live state and the count here, the
          actions alone in the bottom bar. Both fade together. */}
      <div
        className={[styles.header, showControls ? '' : styles.headerHidden].join(' ')}
        data-testid="viewer-header"
      >
        <div className={styles.status}>
          <LiveBadge state={LIVE_STATE[status]} />
          {/* The code a viewer can read out to a friend; the chip copies its
              link, as on the broadcaster and in a room. */}
          <CodeChip
            code={broadcastId}
            copyLabel={shareable ? 'Share link' : 'Copy link'}
            share={shareable}
            copied={copied}
            onCopy={shareable ? shareLink : copyLink}
          />
          {/* The relay's fleet-global count, an honest total (includes this
              viewer). */}
          {status === 'watching' && stats?.viewerCount != null && <AudienceChip count={stats.viewerCount} />}
        </div>
      </div>

      <div
        className={[styles.controls, showControls ? '' : styles.controlsHidden].join(' ')}
        data-testid="viewer-controls"
      >
        <div className={styles.actions}>
          {/* The preset pill — the one tuning control an average
              viewer meets. Text, not an icon, because its label IS the state
              readout. The accessible name carries the "Playback quality"
              prefix the visible label drops for width. */}
          {/* On a phone it is in ⋮ (F16), as in a room. */}
          {!narrow && (
            <button
              ref={presetButtonRef}
              type="button"
              className={styles.presetPill}
              aria-haspopup="menu"
              aria-expanded={presetMenu != null}
              aria-label={`Playback quality: ${presetLabel(currentPreset)}`}
              onClick={(e) => {
                if (presetMenu) {
                  setPresetMenu(null);
                  return;
                }
                // Same geometry as the "⋮" button: grow up-left from the pill's
                // top-right, or the bottom-bar viewport clamp puts the menu back
                // over the control that opened it.
                const r = e.currentTarget.getBoundingClientRect();
                // Close the other menu explicitly. A pointer already does this
                // via ContextMenu's outside-pointerdown listener, but a keyboard
                // activation fires click with no pointerdown at all — so without
                // this, Enter on the pill leaves both menus on screen.
                setMenu(null);
                setPresetMenu({ x: r.right, y: r.top - 6 });
              }}
            >
              {presetLabel(currentPreset)}
              <span className={styles.presetPillCaret} aria-hidden="true">
                ▾
              </span>
            </button>
          )}
          {/* Mute + volume, rendered only when the stream actually carries
              audio. */}
          {audio.present && (
            <VolumeControl
              className={styles.audioControls}
              compact={narrow}
              label="Volume"
              muteLabel="Mute"
              unmuteLabel="Unmute"
              volume={audio.volume}
              muted={audio.muted}
              onVolume={audio.setVolume}
              onMutedChange={audio.setMuted}
              onOpenChange={setVolumeOpen}
            />
          )}
          {/* The shared order: … stats · ⋮ · fullscreen · exit. */}
          <IconButton label={showStats ? 'Hide stats' : 'Show stats'} onClick={() => setShowStats((s) => !s)}>
            <StatsIcon />
          </IconButton>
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
              // Grow up-left from the button's top-right corner: anchored
              // top-left it would cover the button itself (the bar sits at the
              // bottom of the viewport, so the viewport clamp pushes the menu
              // back up over it) — and then a second tap would hit a menu item
              // instead of dismissing.
              const r = e.currentTarget.getBoundingClientRect();
              setPresetMenu(null); // see the preset pill's handler
              setMenu({ x: r.right, y: r.top - 6, anchor: 'bottom-right' });
            }}
          >
            <MoreIcon />
          </IconButton>
          <IconButton
            label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            onClick={() => toggleFullscreen()}
          >
            {isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
          </IconButton>
          <IconButton label="Leave" tone="danger" onClick={leaveStream}>
            <LeaveIcon />
          </IconButton>
        </div>
      </div>

      {menu && (
        <ContextMenu
          items={menuItems}
          x={menu.x}
          y={menu.y}
          anchor={menu.anchor}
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
          anchorRef={narrow ? menuButtonRef : presetButtonRef}
          sheet={menuSheet}
          onClose={() => setPresetMenu(null)}
        />
      )}

      {safetySheet && (
        <SafetySheet
          mode={safetySheet}
          target={{ kind: 'stream', name: streamName(broadcastId), broadcastIds: [broadcastId] }}
          server={safetyBlocks.server}
          host={safetyBlocks.host}
          {...(relayTakesReports(relayIdentity) ? { send: sendStreamReport } : {})}
          onClose={() => setSafetySheet(null)}
        />
      )}

      {/* Rendered here, inside the viewer root — in CSS pseudo-fullscreen
          the root IS the fullscreen element, so a panel portalled to
          document.body would be invisible exactly on the iPhone that needs
          it most. */}
      {showSettings && (
        <ViewerSettingsPanel
          config={playbackConfig}
          interpolationAvailable={stats == null ? null : stats.interpolation != null}
          dvrStripingAvailable={stats?.stripeDvrCapable === true}
          onPreset={applyPreset}
          onParity={chooseParity}
          onStriping={chooseStripeMode}
          onInterpolation={chooseInterpolation}
          onResetAdvanced={resetAdvanced}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
    </PortalHost>
  );
}
