import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { YouChip } from '../../ui/Chips';
import { createPortal } from 'react-dom';
import styles from './room.module.css';
import { Button } from '../../ui/Button';
import { IconButton } from '../../ui/IconButton';
import { OpenIcon, SpeakerIcon, SpeakerMutedIcon } from '../../ui/Icons';
import { useNativePresentation } from '../viewer/useNativePresentation';
import { useViewerConnection } from '../viewer/useViewerConnection';
import { elementFullscreenAvailable } from '../../lib/useFullscreen';
import { isFullErrorKind } from '../viewer/fullRefusal';
import { StatsOverlay } from '../viewer/StatsOverlay';
import { DiagnosticsBuffer } from '../../lib/diagnostics';
import type { ViewerStats } from '../../transport/viewer';
import type { AudioOutput } from '../viewer/audioSink';
import type { PlaybackConfig } from '../viewer/playbackPresets';
import type { RoomAttachment } from '../../transport/wire';
import { buildViewLink } from '../../lib/shareLink';
import { loadTileVolume, saveTileVolume } from './roomPrefs';
import { TILE_AUTO_RETRIES, TILE_RETRY_DELAYS_MS } from './tileRetry';
import type { Rect } from './fitLayout';
import { useCompact } from '../../lib/useMediaMatch';
import { useFlash } from '../../lib/useFlash';

export type TileVariant = 'grid' | 'focus' | 'small';

// Grid only: which stage edges the tile touches (RoomScreen computes it from
// the tile's row). The label steps below the header band on a top-row tile
// and the streamer's face above the footer band on a bottom-row tile; the video
// itself stays edge to edge.
export interface TileEdges {
  top: boolean;
  bottom: boolean;
  // Fit only (docs/87 D10): how far, in px, the label and the face step
  // in from the tile's own top and bottom to clear the room's chrome bands.
  topOffset?: number;
  bottomOffset?: number;
}

// Reports the stream's decoded size (docs/87 D7); the room keeps the shape.
export type AspectReport = (broadcastId: string, width: number, height: number) => void;

// iPhone native fullscreen: the tile's hidden video, and the hand-over of the
// sound to and from the native player.
export interface NativeSurface {
  video: HTMLVideoElement;
  onEnter: () => void;
  onExit: () => void;
}

interface FrameProps {
  attachment: RoomAttachment;
  // 1-based: the number key that focuses this POV.
  index: number;
  // Position in the focus strip (small tiles only).
  stripIndex?: number;
  variant: TileVariant;
  edges?: TileEdges;
  // Fit only: the tile's box on the stage, in px.
  box?: Rect;
  // The decoded frame size, for the e2e (data-frame-w/h).
  frameSize?: { width: number; height: number } | null;
  own: boolean;
  showChrome: boolean;
  status: string;
  frames: number;
  onFocus: (broadcastId: string) => void;
  // The tile's own audio controls (grid: a volume pill, focus: a mute), or
  // nothing when the stream carries no audio.
  audioControls?: ReactNode;
  // What is painted: the remote canvas or the broadcaster's local preview.
  surface: ReactNode;
  // Centred state text, if any.
  state?: ReactNode;
  // A right-click on the tile; absent ⇒ the room's own menu handles it.
  onContextMenu?: (e: MouseEvent<HTMLDivElement>) => void;
  face?: ReactNode;
  speaking?: boolean;
  focusOnClick?: boolean;
}

// A click on one of these inside a tile is theirs, not the tile's: its
// tools, the streamer's face.
function ownsTileClick(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.closest('button, a, input, label, [role="slider"], [data-testid="tile-face"]') !== null ||
    (styles.tileTools !== undefined && target.closest(`.${styles.tileTools}`) !== null)
  );
}

// The tile shell shared by a remote POV and the broadcaster's own preview:
// the number badge + label with the tile's controls, the state overlay and
// the "open full-screen" #/view/ link.
function TileFrame({
  attachment,
  index,
  stripIndex,
  variant,
  edges,
  box,
  frameSize,
  own,
  showChrome,
  status,
  frames,
  onFocus,
  audioControls,
  surface,
  state,
  onContextMenu,
  face,
  speaking = false,
  focusOnClick = false,
}: FrameProps) {
  const { broadcastId } = attachment;
  const away = !attachment.live;
  const chromeCls = showChrome ? '' : styles.chromeHidden;
  const small = variant === 'small';
  // R91 (docs/95 D8): in a room with cameras, a click on a screen among
  // several makes it the big one.
  const clickFocuses = focusOnClick && variant === 'grid';
  const style: Record<string, string | number> = {};
  if (stripIndex !== undefined) style['--i'] = stripIndex;
  if (box) {
    style.left = `${box.x}px`;
    style.top = `${box.y}px`;
    style.width = `${box.w}px`;
    style.height = `${box.h}px`;
  }
  // The frame's shape, for the name's place on the picture (mobile review
  // F5, room.module.css .tileHead).
  if (frameSize && frameSize.width > 0) style['--ar'] = String(frameSize.height / frameSize.width);
  if (edges?.topOffset !== undefined) style['--edge-top'] = `${edges.topOffset}px`;
  if (edges?.bottomOffset !== undefined) style['--edge-bottom'] = `${edges.bottomOffset}px`;
  return (
    <div
      className={styles.tile}
      style={Object.keys(style).length > 0 ? (style as CSSProperties) : undefined}
      data-testid="room-tile"
      data-broadcast-index={index}
      data-variant={variant}
      data-edge-top={edges?.top ? 'true' : undefined}
      data-edge-bottom={edges?.bottom ? 'true' : undefined}
      data-frame-w={frameSize ? frameSize.width : undefined}
      data-frame-h={frameSize ? frameSize.height : undefined}
      data-own={own ? 'true' : undefined}
      data-focused={variant === 'focus' ? 'true' : undefined}
      data-speaking={speaking ? 'true' : undefined}
      data-status={status}
      data-frames={frames}
      role={small ? 'button' : undefined}
      tabIndex={small ? 0 : undefined}
      aria-label={small ? `Focus ${attachment.label || `stream ${index}`}` : undefined}
      data-click-focus={clickFocuses ? 'true' : undefined}
      onClick={
        small
          ? () => onFocus(broadcastId)
          : clickFocuses
            ? (e) => {
                if (!ownsTileClick(e.target)) onFocus(broadcastId);
              }
            : undefined
      }
      onContextMenu={onContextMenu}
      onKeyDown={
        small
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onFocus(broadcastId);
              }
            }
          : undefined
      }
    >
      {surface}

      <div className={`${styles.tileHead} ${chromeCls}`}>
        <span className={styles.tileKey} aria-hidden="true">
          {index}
        </span>
        {/* No per-POV viewer count here: the header carries the room's
            totals and the panel the per-stream figure. */}
        <span className={styles.tileLabel} data-live={away ? 'false' : 'true'}>
          {attachment.label || broadcastId}
          {own && <YouChip />}
          {away && <span>· away</span>}
        </span>
        {/* F10 (UX audit): the tile's own volume and pop-out sit by its name,
            so they read as this stream's, not as a second copy of the
            footer's master volume (they used to float just above it). */}
        {!small && (
          <span className={styles.tileTools}>
            {audioControls}
            {/* A plain #/view/ link, in a new tab so the room stays. */}
            <a
              className={styles.openLink}
              href={buildViewLink(broadcastId)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${attachment.label || broadcastId} full-screen`}
              title="Open full-screen"
            >
              <OpenIcon />
            </a>
          </span>
        )}
      </div>

      {state && <div className={styles.tileState}>{state}</div>}

      {/* R89 (docs/93 D15): the streamer's face rides their own stream, and
          stays when the chrome fades (D30). This is the area it may be
          dragged in (D29). */}
      {face && (
        <div className={styles.tileFace} data-testid="tile-face">
          {face}
        </div>
      )}
    </div>
  );
}

interface Props {
  attachment: RoomAttachment;
  index: number;
  stripIndex?: number;
  variant: TileVariant;
  edges?: TileEdges;
  config: PlaybackConfig;
  audioOutput: AudioOutput | null;
  // Focus mode: every non-focused tile is silenced through its sink, never
  // torn down.
  suppressed: boolean;
  own: boolean;
  showChrome: boolean;
  roomKey: string | null;
  // R93 (docs/97 D4): the room view's telemetry gate.
  telemetryAllowed?: boolean;
  onFocus: (broadcastId: string) => void;
  box?: Rect;
  onAspect?: AspectReport;
  // The tile's stats: the room owns which tile's panel is open (one at a
  // time); the tile owns the stats and draws the panel into `statsHost`,
  // the room root, because a tile clips its content.
  statsOpen?: boolean;
  statsHost?: HTMLElement | null;
  onTileMenu?: (broadcastId: string, x: number, y: number) => void;
  onCloseStats?: () => void;
  // R89 (docs/93 §5.5): the streamer's face, drawn on the tile (bottom left
  // in Grid and Fit, the corner of a Focus thumbnail), and whether the
  // streamer is speaking (D16: an outline on the tile). Both only in a room
  // with cameras.
  face?: ReactNode;
  speaking?: boolean;
  // R91 (docs/95 D8), a room with cameras only: a click on this screen,
  // shown among several, makes it the big one.
  focusOnClick?: boolean;
  // This is the stream iPhone native fullscreen would present; the tile then
  // keeps its hidden video ready and reports it (null when it goes away).
  nativeWanted?: boolean;
  onNativeSurface?: (broadcastId: string, surface: NativeSurface | null) => void;
  // The room's master level: the native player plays outside the mixer.
  masterVolume?: number;
  masterMuted?: boolean;
  // iPhone's merged picture: how many frames a second this tile hands over.
  mergeFps?: number;
  onMergeFrame?: (broadcastId: string, frame: VideoFrame) => void;
}

// What the current attempt's session is doing, as far as retrying goes.
// 'fatal' is an unplayable stream: a re-dial in the same browser fails the
// same way, so it is never retried.
type SessionPhase = 'pending' | 'watching' | 'dead' | 'fatal';

// One attached POV. The session lives in RoomTileSession; this keeps the
// attempt counter that keys it. The canvas transfers to the worker only
// once, so a retry is a remount with a new canvas, never a re-run of the
// connection effect.
export function RoomTile(props: Props) {
  const live = props.attachment.live;
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<SessionPhase>('pending');
  // Attempts in a row that never reached 'watching' (sets the delay), and
  // the automatic retries left before only a tap re-dials.
  const streakRef = useRef(0);
  const budgetRef = useRef(TILE_AUTO_RETRIES);
  const wasLiveRef = useRef(live);

  const retry = useCallback(() => {
    streakRef.current += 1;
    setPhase('pending');
    setAttempt((a) => a + 1);
  }, []);

  const onPhase = useCallback((p: SessionPhase) => {
    if (p === 'watching') {
      streakRef.current = 0;
      budgetRef.current = TILE_AUTO_RETRIES;
    }
    setPhase(p);
  }, []);

  // Declared before the scheduler so a flip refills the budget first.
  useEffect(() => {
    if (live && !wasLiveRef.current) budgetRef.current = TILE_AUTO_RETRIES;
    wasLiveRef.current = live;
  }, [live]);

  useEffect(() => {
    if (phase !== 'dead' || !live || budgetRef.current <= 0) return;
    const delay = TILE_RETRY_DELAYS_MS[Math.min(streakRef.current, TILE_RETRY_DELAYS_MS.length - 1)];
    const t = setTimeout(() => {
      budgetRef.current -= 1;
      retry();
    }, delay);
    return () => clearTimeout(t);
  }, [phase, live, retry]);

  return <RoomTileSession key={attempt} {...props} onPhase={onPhase} onRetry={retry} />;
}

interface SessionProps extends Props {
  onPhase: (p: SessionPhase) => void;
  onRetry: () => void;
}

// One attempt's /subscribe session (useViewerConnection; the parent keys
// the tile on the broadcast ID so a mode switch never remounts it), its own
// volume pill in grid mode and the number-key badge.
function RoomTileSession({
  attachment,
  index,
  stripIndex,
  variant,
  edges,
  config,
  audioOutput,
  suppressed,
  own,
  showChrome,
  roomKey,
  telemetryAllowed = true,
  onFocus,
  box,
  onAspect,
  onPhase,
  onRetry,
  statsOpen = false,
  statsHost = null,
  onTileMenu,
  onCloseStats,
  face,
  speaking,
  focusOnClick,
  nativeWanted = false,
  onNativeSurface,
  masterVolume = 1,
  masterMuted = false,
  mergeFps = 0,
  onMergeFrame,
}: SessionProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { broadcastId } = attachment;
  // Read once per mount: the tile's level is its own persisted preference.
  const [initialVolume] = useState(() => loadTileVolume(broadcastId));
  // An iPhone: its fullscreen needs the mux fork, asked for when the worker
  // starts. It stays idle until this tile is the wanted one.
  const [gated] = useState(() => !elementFullscreenAvailable());
  const { status, stats, audio, presentation, setFrameTap, popFull, endReason, errorFatal, errorKind, codec, telemetrySessionId } = useViewerConnection(
    broadcastId,
    canvasRef,
    config.playout,
    config.interpolation,
    gated,
    config.delivery,
    config.parity === 'auto' ? undefined : config.parity,
    config.striping,
    {
      audioOutput: audioOutput ?? undefined,
      audioPrefs: 'session',
      // The broadcaster hears their own game already.
      initialMuted: own,
      initialVolume,
      roomKey,
      telemetryAllowed,
    },
  );

  useEffect(() => {
    if (mergeFps <= 0 || !onMergeFrame) return;
    setFrameTap(mergeFps, (frame) => onMergeFrame(broadcastId, frame));
  }, [mergeFps, onMergeFrame, broadcastId, setFrameTap]);
  const merging = mergeFps > 0;
  useEffect(() => {
    if (!merging) return;
    return () => setFrameTap(0, null);
  }, [merging, setFrameTap]);

  // docs/87 D7: the stream's shape, from the decoded frames themselves.
  const frameW = stats?.frameWidth ?? 0;
  const frameH = stats?.frameHeight ?? 0;
  useEffect(() => {
    if (frameW > 0 && frameH > 0) onAspect?.(broadcastId, frameW, frameH);
  }, [onAspect, broadcastId, frameW, frameH]);

  // The stats panel's sample window, as the standalone viewer keeps it: the
  // received bitrate needs two samples, so it fills whether or not the
  // panel is open. A retry's new session starts a new one.
  const [diag] = useState(() => new DiagnosticsBuffer<ViewerStats>());
  useEffect(() => {
    if (stats) diag.push(stats);
  }, [diag, stats]);
  const [statsCopied, flashStatsCopied] = useFlash(1800);
  const copyDiagnostics = useCallback(() => {
    const json = diag.build({ surface: 'viewer', broadcastId, codec, telemetrySessionId });
    void navigator.clipboard?.writeText(json).then(flashStatsCopied);
  }, [diag, broadcastId, codec, telemetrySessionId, flashStatsCopied]);

  const {
    video: nativeVideo,
    element: nativeElement,
    onNativeEnter,
    onNativeExit,
  } = useNativePresentation({
    gated,
    wanted: nativeWanted,
    status,
    presentation,
    audio,
    deliveryMode: config.delivery,
    suppressed,
    outputVolume: masterVolume,
    outputMuted: masterMuted,
  });
  useEffect(() => {
    if (!nativeVideo || !onNativeSurface) return;
    onNativeSurface(broadcastId, { video: nativeVideo, onEnter: onNativeEnter, onExit: onNativeExit });
    return () => onNativeSurface(broadcastId, null);
  }, [nativeVideo, onNativeSurface, broadcastId, onNativeEnter, onNativeExit]);

  const setVolume = useCallback(
    (v: number) => {
      if (audio.muted && v > 0) audio.setMuted(false);
      audio.setVolume(v);
      saveTileVolume(broadcastId, v);
    },
    [audio, broadcastId],
  );

  const away = !attachment.live;
  const offline = status === 'error' || status === 'ended';
  // A 'stopped' end keeps redialling the code underneath (docs/79 D7), so
  // only an error or any other end leaves the session dead.
  const dead = status === 'error' || (status === 'ended' && endReason !== 'stopped');
  const fatal = status === 'error' && errorFatal;
  const small = variant === 'small';

  useEffect(() => {
    onPhase(fatal ? 'fatal' : dead ? 'dead' : status === 'watching' ? 'watching' : 'pending');
  }, [onPhase, fatal, dead, status]);

  let state: ReactNode = null;
  if (away) {
    state = <span>{small ? 'Away' : 'The streamer is away — their stream comes back when they do.'}</span>;
  } else if (status === 'connecting') {
    state = (
      <>
        <div className={`${styles.spinner} ${styles.spinnerSmall}`} aria-hidden="true" />
        {!small && <span>Connecting…</span>}
      </>
    );
  } else if (offline) {
    state = (
      <>
        <span>{small ? 'Offline' : 'This stream is offline right now.'}</span>
        {/* A small tile is itself the focus button; Retry is on the
            focused one. */}
        {dead && !fatal && !small && (
          <Button variant="secondary" className={styles.tileRetry} onClick={onRetry}>
            Retry
          </Button>
        )}
      </>
    );
  } else if (popFull) {
    // docs/76 item 35: past the party's internet budget. The session keeps
    // retrying every 20 s and the tile joins when a slot frees; the label is
    // on the tile's own bar.
    state = <span>Party-only right now</span>;
  } else if (status === 'reconnecting' && isFullErrorKind(errorKind)) {
    // 4018/4019: the broadcast or the relay is at its viewer limit. The
    // session retries every 20 s and the tile joins when a slot frees.
    state = <span>Full right now</span>;
  } else if (status === 'reconnecting') {
    state = <span>Reconnecting…</span>;
  }

  const muteButton = (
    <IconButton
      label={audio.muted ? `Unmute ${attachment.label || broadcastId}` : `Mute ${attachment.label || broadcastId}`}
      onClick={() => audio.setMuted(!audio.muted)}
    >
      {audio.muted ? <SpeakerMutedIcon /> : <SpeakerIcon />}
    </IconButton>
  );
  // A phone's tile carries a mute, not a slider: a phone always had only
  // that (its rooms were Focus only until grid and fit came to phones), and a
  // slider on every stacked tile crowded them. The footer's master volume
  // sets the level.
  // A phone, upright or on its side (mobile review F4), gets the mute chip,
  // never an inline slider.
  const narrow = useCompact();
  const audioControls = !audio.present ? null : variant === 'grid' && !narrow ? (
    <span className={styles.volumePill}>
      {muteButton}
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={audio.muted ? 0 : audio.volume}
        aria-label={`Volume for ${attachment.label || broadcastId}`}
        // The slim track fills to the level (room.module.css).
        style={{ '--fill': `${Math.round((audio.muted ? 0 : audio.volume) * 100)}%` } as CSSProperties}
        onChange={(e) => setVolume(Number(e.target.value))}
      />
    </span>
  ) : (
    muteButton
  );

  const onContextMenu = onTileMenu
    ? (e: MouseEvent<HTMLDivElement>) => {
        e.preventDefault();
        e.stopPropagation();
        onTileMenu(broadcastId, e.clientX, e.clientY);
      }
    : undefined;

  return (
    <>
      <TileFrame
        attachment={attachment}
        index={index}
        stripIndex={stripIndex}
        variant={variant}
        edges={edges}
        box={box}
        frameSize={frameW > 0 && frameH > 0 ? { width: frameW, height: frameH } : null}
        own={own}
        showChrome={showChrome}
        status={status}
        frames={stats?.framesCompleted ?? 0}
        onFocus={onFocus}
        audioControls={audioControls}
        surface={
          <>
            <canvas ref={canvasRef} className={styles.tileCanvas} />
            {nativeElement}
          </>
        }
        state={state}
        onContextMenu={onContextMenu}
        face={face}
        speaking={speaking}
        focusOnClick={focusOnClick}
      />
      {statsOpen &&
        statsHost &&
        createPortal(
          <StatsOverlay
            stats={stats}
            codec={codec}
            bitrateBps={(() => {
              const bytesRate = diag.rate((s) => s.videoBytesReceived);
              return bytesRate == null ? null : bytesRate * 8;
            })()}
            telemetrySessionId={telemetrySessionId}
            streamName={attachment.label || broadcastId}
            footer="Right-click the tile to toggle"
            onClose={() => onCloseStats?.()}
            onCopy={copyDiagnostics}
            copied={statsCopied}
          />,
          statsHost,
        )}
    </>
  );
}

interface OwnProps {
  attachment: RoomAttachment;
  index: number;
  stripIndex?: number;
  variant: TileVariant;
  edges?: TileEdges;
  box?: Rect;
  preview: MediaStream;
  showChrome: boolean;
  onFocus: (broadcastId: string) => void;
  onAspect?: AspectReport;
  face?: ReactNode;
  speaking?: boolean;
  focusOnClick?: boolean;
  // The preview's element, which iPhone's merged picture draws from.
  onPreviewVideo?: (video: HTMLVideoElement | null) => void;
}

// The web broadcaster's own tile paints the LOCAL
// capture preview — no /subscribe session to their own broadcast, so the
// room costs them no extra uplink and shows no relay round-trip; and it is
// muted by construction (they hear their game already).
export function OwnPreviewTile({
  attachment,
  index,
  stripIndex,
  variant,
  edges,
  box,
  preview,
  showChrome,
  onFocus,
  onAspect,
  face,
  speaking,
  focusOnClick,
  onPreviewVideo,
}: OwnProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [frameSize, setFrameSize] = useState<{ width: number; height: number } | null>(null);
  // docs/87 D7: the local preview's shape is the video's own size.
  const { broadcastId } = attachment;
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const read = () => {
      const width = el.videoWidth;
      const height = el.videoHeight;
      if (!(width > 0 && height > 0)) return;
      setFrameSize((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }));
      onAspect?.(broadcastId, width, height);
    };
    read();
    el.addEventListener('loadedmetadata', read);
    el.addEventListener('resize', read);
    return () => {
      el.removeEventListener('loadedmetadata', read);
      el.removeEventListener('resize', read);
    };
  }, [onAspect, broadcastId]);
  useEffect(() => {
    onPreviewVideo?.(videoRef.current);
    return () => onPreviewVideo?.(null);
  }, [onPreviewVideo]);
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.srcObject = preview;
    void el.play?.()?.catch?.(() => {
      /* autoplay races on mount */
    });
    return () => {
      el.srcObject = null;
    };
  }, [preview]);
  return (
    <TileFrame
      attachment={attachment}
      index={index}
      stripIndex={stripIndex}
      variant={variant}
      edges={edges}
      box={box}
      frameSize={frameSize}
      own
      showChrome={showChrome}
      status="preview"
      frames={0}
      onFocus={onFocus}
      surface={<video ref={videoRef} className={styles.tileCanvas} muted playsInline data-testid="own-preview" />}
      state={attachment.live ? null : <span>Your stream is reconnecting…</span>}
      face={face}
      speaking={speaking}
      focusOnClick={focusOnClick}
    />
  );
}
