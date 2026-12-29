import { PickerWait } from './PickerWait';
import styles from './broadcaster.module.css';
import { Button } from '../../ui/Button';
import { GlassPanel } from '../../ui/GlassPanel';
import { IconButton } from '../../ui/IconButton';
import { CloseIcon, GearIcon, HomeIcon, PlayIcon, ScreenIcon } from '../../ui/Icons';
import { SITE_DOWNLOAD_URL } from '../../config';
import { HOME } from '../../routing';
import type { ReactNode } from 'react';
import {
  AUDIO_TIP,
  DESKTOP_CARD_TEXT,
  NATIVE_TIP,
  PHONE_AUDIO_TIP,
  NOTHING_SHARED_BLOCKED,
  NOTHING_SHARED_TEXT,
  NOTHING_SHARED_TITLE,
  ROOM_TIP,
  PHONE_CARD_TEXT,
  PHONE_TIPS,
  audioReactiveNote,
  captureSurfaceNote,
  type TipCopy,
  WHOLE_SCREEN_TIP,
} from './captureGuidance';
import { unsupportedCopy } from './phoneCapture';
import type { BroadcastStats } from '../../transport/broadcaster';
import type { CaptureGuidance } from './useCaptureGuidance';
import type { Status } from './usePublishSession';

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

// The card before a broadcast: Start (or why it can't), the desktop app's
// offer, the sharing tips, and what the last broadcast left to say.
export function PrestartCard({
  status,
  errorWhileLive,
  error,
  slowHint,
  beginStart,
  capture,
  touch,
  handoffOffered,
  handoffHref,
  onHandoff,
  reclaimFailedNote,
  backgroundStopNote,
  pickerOpen,
  pickerCancelled,
  roomChip,
  toggleSettings,
}: {
  status: Status;
  errorWhileLive: boolean;
  error: string | null;
  // Nobody has answered the connect for a while (useSlowConnectHint).
  slowHint: string | null;
  beginStart: () => void;
  capture: CaptureGuidance;
  touch: boolean;
  handoffOffered: boolean;
  handoffHref: string;
  onHandoff: () => void;
  reclaimFailedNote: string | null;
  backgroundStopNote: string | null;
  pickerOpen: boolean;
  pickerCancelled: boolean;
  roomChip: ReactNode;
  toggleSettings: () => void;
}) {
  const { guidance, shareSupport, pageLinkCopied, sendPageToComputer, tipsOpen, toggleTips } = capture;
  return (
    <GlassPanel className={styles.card}>
      <div className={styles.brand}>gawk</div>
      <p className={styles.kicker}>broadcast</p>

      {status === 'error' ? (
        <>
          <h1 className={styles.title}>{errorWhileLive ? 'Your broadcast stopped' : 'Couldn’t start'}</h1>
          <p className={styles.errorText}>{error}</p>
          {slowHint && <p className={styles.cardText}>{slowHint}</p>}
          <Button onClick={beginStart}>Try again</Button>
          {roomChip}
        </>
      ) : status === 'idle' && pickerCancelled ? (
        <>
          <div className={styles.pickerWait} role="alert">
            <h1 className={styles.title}>{NOTHING_SHARED_TITLE}</h1>
            <p className={styles.pickerWaitText}>{NOTHING_SHARED_TEXT}</p>
          </div>
          <Button className={styles.startBtn} onClick={beginStart}>
            Try again
          </Button>
          {roomChip}
          <p className={styles.cardText}>{NOTHING_SHARED_BLOCKED}</p>
        </>
      ) : status === 'connecting' && pickerOpen ? (
        <PickerWait />
      ) : status === 'connecting' || status === 'stopping' ? (
        <>
          <div className={styles.spinner} aria-hidden="true" />
          <p className={styles.cardText}>
            {status === 'connecting' ? 'Starting…' : 'Stopping…'}
          </p>
          {slowHint && (
            <p className={styles.cardText} role="status">
              {slowHint}
            </p>
          )}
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
          <p className={styles.cardText}>{touch ? PHONE_CARD_TEXT[guidance] : DESKTOP_CARD_TEXT}</p>
          <Button className={styles.startBtn} onClick={beginStart}>
            <PlayIcon /> Start a stream
          </Button>
          {roomChip}
          {/* The anchor's own navigation is the launch: it carries the
              click's activation (docs/69 D4). */}
          {handoffOffered && (
            <a href={handoffHref} className={styles.handoffOffer} onClick={onHandoff}>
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
              onClick={toggleTips}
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
                  (guidance === 'unsupported' ? [...PHONE_TIPS, PHONE_AUDIO_TIP] : PHONE_TIPS).map((tip) => (
                    <p key={tip} className={styles.tipText}>
                      {tip}
                    </p>
                  ))
                ) : (
                  <>
                    <p className={styles.tipText}>{WHOLE_SCREEN_TIP}</p>
                    <TipLine copy={AUDIO_TIP[guidance]} />
                    <TipLine copy={NATIVE_TIP} />
                    <p className={styles.tipText}>{ROOM_TIP}</p>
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
      {(status === 'connecting' || status === 'stopping') && roomChip}

      <div className={styles.cardFoot}>
        <Button variant="ghost" onClick={toggleSettings}>
          <GearIcon /> Settings
        </Button>
        <Button variant="ghost" onClick={() => (window.location.hash = HOME)}>
          <HomeIcon /> Home
        </Button>
      </div>
    </GlassPanel>
  );
}

// Reactive live notes, read from signals that already exist —
// stats.audioState (from the pipeline) and the preview stream's
// capture surface (UI-local, fully optional-chained so a teardown race or a
// trackless test fake yields undefined → no hint, never a throw). Each fires
// only where it is actionable and not previously dismissed.
export function LiveHints({
  sourceStream,
  stats,
  capture,
}: {
  sourceStream: MediaStream | null;
  stats: BroadcastStats | null;
  capture: CaptureGuidance;
}) {
  const displaySurface = sourceStream?.getVideoTracks?.()[0]?.getSettings?.().displaySurface;
  const audioNote = capture.audioHintDismissed
    ? null
    : audioReactiveNote(stats?.audioState ?? 'off', capture.audioSupported);
  const windowNote = capture.windowHintDismissed ? null : captureSurfaceNote(displaySurface);
  if (!audioNote && !windowNote) return null;
  return (
    <div className={styles.hints}>
      {audioNote && (
        <div className={styles.hint} role="status">
          <span>{audioNote.text}</span>
          <IconButton label="Dismiss audio note" className={styles.hintDismiss} onClick={capture.dismissAudioHint}>
            <CloseIcon />
          </IconButton>
        </div>
      )}
      {windowNote && (
        <div className={styles.hint} role="status">
          <span>{windowNote.text}</span>
          <IconButton label="Dismiss window note" className={styles.hintDismiss} onClick={capture.dismissWindowHint}>
            <CloseIcon />
          </IconButton>
        </div>
      )}
    </div>
  );
}
