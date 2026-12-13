import { useCallback, useState } from 'react';
import { shareLinkOrCopy } from '../../lib/shareLink';
// Capture and audio guidance is gated on the real audio capability (never UA
// sniffing) and never sits on the start path.
import {
  audioGuidanceForBrowser,
  audioLaneSupported,
  dismissHint,
  HINT_AUDIO_MISSING_KEY,
  HINT_WINDOW_SHARE_KEY,
  isHintDismissed,
} from './captureGuidance';
import { screenShareSupport } from './phoneCapture';

// What the page tells the broadcaster about capture: the browser-aware
// audio copy, the dismissible live notes, the sharing tips, and — where the
// browser can't share a screen at all — the way to a computer.
export function useCaptureGuidance() {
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
  const dismissAudioHint = () => {
    dismissHint(HINT_AUDIO_MISSING_KEY);
    setAudioHintDismissed(true);
  };
  const dismissWindowHint = () => {
    dismissHint(HINT_WINDOW_SHARE_KEY);
    setWindowHintDismissed(true);
  };
  // Controlled (not native <details>) so the reveal animates its real height in
  // both directions — the card's height is content-driven, so it reflows
  // smoothly with it instead of snapping.
  const [tipsOpen, setTipsOpen] = useState(false);
  // Mobile review F1: a browser with no screen sharing (Android, Safari
  // before iOS 27) is told so before the tap, and a touch screen that can
  // share (Safari on iOS 27) gets a phone's words.
  const [shareSupport] = useState(screenShareSupport);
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

  return {
    audioSupported,
    guidance,
    audioHintDismissed,
    dismissAudioHint,
    windowHintDismissed,
    dismissWindowHint,
    tipsOpen,
    toggleTips: () => setTipsOpen((o) => !o),
    shareSupport,
    pageLinkCopied,
    sendPageToComputer,
  };
}

export type CaptureGuidance = ReturnType<typeof useCaptureGuidance>;
