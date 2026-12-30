import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { ViewerDeliveryMode } from '../transport/resilient';
import type { FullscreenTier } from './featureGates';
import { ENTRY_SEEK_SLACK_S, liveEdgePolicy, liveEdgeSeekTarget } from './liveEdge';
import { PresentationWatchdog, type PresentationWatchdogStats } from './presentationWatchdog';
import { isTouchDevice } from './touch';

// Mobile review F2: a phone's fullscreen turns the picture sideways, as
// YouTube's does. Screen Orientation lock works on Android only (iOS Safari
// has no lock, and on iPhone tier 1 never runs), and only while fullscreen.
// Best-effort both ways: a refusal leaves the orientation to the person.
interface LockableOrientation {
  lock?: (o: string) => Promise<void>;
  unlock?: () => void;
}

function orientation(): LockableOrientation | null {
  return typeof screen !== 'undefined' ? ((screen as unknown as { orientation?: LockableOrientation }).orientation ?? null) : null;
}

export type StageOrientation = 'landscape' | 'portrait';

// Locks to the picture's own orientation (review round 1 on #924): a
// portrait stream, an iPhone broadcasting, stays upright.
function lockOrientation(to: StageOrientation | null): void {
  if (to === null || !isTouchDevice()) return;
  try {
    void orientation()?.lock?.(to)?.catch?.(() => {});
  } catch {
    // no Screen Orientation API
  }
}

function unlockOrientation(): void {
  try {
    orientation()?.unlock?.();
  } catch {
    // nothing was locked
  }
}

// Fullscreen for a target element, in tiers. Where the Element Fullscreen API
// exists (desktop, Android, iPad) tier 1 is the whole feature. On iPhone
// (WebKit ships the API on iPadOS only, and every iOS browser is WebKit) the
// toggle tries the one native fullscreen there, webkitEnterFullscreen() on the
// MSE-fed presentation video, and falls through to CSS pseudo-fullscreen so
// the button always visibly does something. The armed video sits paused, so
// entry seeks it to the live edge and plays it in the gesture; exit pauses it
// again so the second decode stops with the native player.
//
// State tracking is per tier: `fullscreenchange` (tier 1),
// `webkitbeginfullscreen`/`webkitendfullscreen` on the video (tier 2 — the
// native fullscreen does NOT fire fullscreenchange), local state (tier 3).
//
// Tier 2 also runs the stall watchdog (presentationWatchdog.ts) for exactly
// the native-fullscreen interval: WebKit pauses an underrun MSE element where
// Chromium would resume it, and the system player gives gawk no other way in.
// It never runs while the element is merely armed (docs/27 Decision 5).

// The device gate: no Element.requestFullscreen is effectively an iPhone.
export function elementFullscreenAvailable(): boolean {
  return (
    typeof document !== 'undefined' &&
    typeof document.documentElement.requestFullscreen === 'function'
  );
}

// webkitEnterFullscreen needs media at readyState ≥ HAVE_METADATA.
const HAVE_METADATA = 1;

// The armed video is paused near the live edge; its buffered ranges keep
// growing under it. Land it the delivery mode's target lag behind the newest
// range's end before playing (liveEdge.ts — the one definition the presenter's
// catch-up shares), or the native player would resume seconds — eventually
// minutes — behind live. Both directions: a playhead pinned at the very end
// has no cushion, and appends only ever arrive at 1×, so the first jitter
// excursion would underrun it (docs/27 finding 3). Seeking exactly to the end
// can also stall at HAVE_CURRENT_DATA. Best-effort: a seek failure must not
// void the gesture path.
function seekToLiveEdge(video: HTMLVideoElement, targetLagS: number): void {
  try {
    const b = video.buffered;
    if (b.length === 0) return;
    const behind = liveEdgeSeekTarget(b, video.currentTime, targetLagS, targetLagS + ENTRY_SEEK_SLACK_S);
    if (behind !== null) {
      video.currentTime = behind;
      return;
    }
    const end = b.end(b.length - 1);
    if (end - video.currentTime < targetLagS - ENTRY_SEEK_SLACK_S) {
      const back = Math.max(b.start(b.length - 1), end - targetLagS);
      if (back < video.currentTime) video.currentTime = back;
    }
  } catch {
    // buffered/seek quirks — the entry attempt proceeds from wherever it is
  }
}

interface WebKitVideoElement extends HTMLVideoElement {
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
}

interface FullscreenState {
  fullscreen: boolean;
  tier: FullscreenTier | null;
}

// The tier-2 transitions the caller reacts to (the audio hand-over). Both
// fire synchronously; the enter hook runs inside the gesture, before play().
export interface FullscreenHooks {
  onNativeEnter?: (video: HTMLVideoElement) => void;
  onNativeExit?: (video: HTMLVideoElement) => void;
  // The picture's orientation from the frames in hand, read when fullscreen
  // starts; null (or absent) locks nothing.
  orientation?: () => StageOrientation | null;
}

export function useFullscreen(
  ref: RefObject<HTMLElement | null>,
  // The hidden presentation <video> on gated devices (null elsewhere and until
  // armed): tier 2's target. An element, not a ref, so the listeners
  // re-attach when it mounts.
  presentationVideo: HTMLVideoElement | null = null,
  hooks: FullscreenHooks = {},
  // Sizes the tier-2 entry seek's cushion (liveEdge.ts). The caller's state,
  // not the transport module flag: that flag lives in whichever context runs
  // the pipeline, which is the viewer worker when one is in use.
  deliveryMode: ViewerDeliveryMode = 'live',
) {
  // Read through a ref: the hooks close over live state (mute preference, the
  // audio sink) and must not re-create `toggle` — which is a dependency of the
  // control bar and the keyboard handler — on every change.
  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;
  // The gate is per-device; sampled once per mount (stable across renders).
  const [tier1Available] = useState(elementFullscreenAvailable);

  const [state, setState] = useState<FullscreenState>(() => ({
    fullscreen: typeof document !== 'undefined' && document.fullscreenElement != null,
    tier:
      typeof document !== 'undefined' && document.fullscreenElement != null ? 'element' : null,
  }));
  const stateRef = useRef(state);
  stateRef.current = state;

  // One watchdog per hook, re-attached as the presentation video changes, so
  // its recovery counters describe the whole viewing session.
  // Its recovery seeks land at the same per-mode cushion as the entry seek.
  const [watchdog] = useState(
    () => new PresentationWatchdog({ rejoinS: liveEdgePolicy(deliveryMode).targetLagS }),
  );
  useEffect(() => {
    watchdog.setRejoinS(liveEdgePolicy(deliveryMode).targetLagS);
  }, [watchdog, deliveryMode]);
  const stallRecoveries = useCallback(
    (): PresentationWatchdogStats | null => (tier1Available ? null : watchdog.getStats()),
    [tier1Available, watchdog],
  );

  // Tier 1 tracking.
  useEffect(() => {
    if (!tier1Available) return;
    const onChange = () => {
      const fs = document.fullscreenElement != null;
      if (!fs) unlockOrientation();
      setState({ fullscreen: fs, tier: fs ? 'element' : null });
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [tier1Available]);

  // Tier 2 tracking: webkitEnterFullscreen does not fire fullscreenchange —
  // state travels on these WebKit-prefixed video events (incl. the system
  // UI's own exit affordance). On exit the hidden video pauses again: playback
  // only exists for the native player, and leaving it running would keep a
  // second decode burning battery under the inline canvas.
  useEffect(() => {
    if (tier1Available || !presentationVideo) return;
    watchdog.attach(presentationVideo);
    const onBegin = () => {
      watchdog.start();
      setState({ fullscreen: true, tier: 'video' });
    };
    const onEnd = () => {
      // Before the pause: the watchdog must never see its own session's exit.
      watchdog.stop();
      try {
        presentationVideo.pause();
      } catch {
        // pausing a hidden video is best-effort
      }
      // The inline sink takes the audio back (the native player was the only
      // thing playing the muxed track).
      hooksRef.current.onNativeExit?.(presentationVideo);
      setState({ fullscreen: false, tier: null });
    };
    presentationVideo.addEventListener('webkitbeginfullscreen', onBegin);
    presentationVideo.addEventListener('webkitendfullscreen', onEnd);
    return () => {
      presentationVideo.removeEventListener('webkitbeginfullscreen', onBegin);
      presentationVideo.removeEventListener('webkitendfullscreen', onEnd);
      watchdog.detach();
      // The element went away while it was the fullscreen one (a room's
      // stream left, a codec change): its webkitendfullscreen can't reach us,
      // so end it here or the button would read "Exit fullscreen" for good.
      if (stateRef.current.fullscreen && stateRef.current.tier === 'video') {
        try {
          (presentationVideo as WebKitVideoElement).webkitExitFullscreen?.();
          presentationVideo.pause();
        } catch {
          // best-effort: the element is leaving the page anyway
        }
        setState({ fullscreen: false, tier: null });
      }
    };
  }, [tier1Available, presentationVideo, watchdog]);

  const toggle = useCallback(() => {
    if (tier1Available) {
      if (document.fullscreenElement) {
        unlockOrientation();
        void document.exitFullscreen?.();
      } else {
        const entering = ref.current?.requestFullscreen?.();
        void entering?.then?.(() => lockOrientation(hooksRef.current.orientation?.() ?? null), () => {});
      }
      return;
    }

    const current = stateRef.current;
    if (current.fullscreen) {
      if (current.tier === 'video') {
        const video = presentationVideo as WebKitVideoElement | null;
        watchdog.stop();
        video?.webkitExitFullscreen?.();
        // webkitendfullscreen confirms (and pauses the hidden video); update
        // eagerly so the button follows the tap even if the event is late,
        // and pause eagerly too: a missed event must not leave a second
        // decode running under the canvas.
        try {
          video?.pause();
        } catch {
          // best-effort
        }
        if (video) hooksRef.current.onNativeExit?.(video);
      }
      setState({ fullscreen: false, tier: null });
      return;
    }

    // Tier 2: the native video fullscreen, synchronously inside the user
    // gesture (an async hop would void it). The armed video is loaded but
    // paused: seek to the live edge, play, enter, all in-gesture.
    const video = presentationVideo as WebKitVideoElement | null;
    if (
      video &&
      typeof video.webkitEnterFullscreen === 'function' &&
      video.readyState >= HAVE_METADATA
    ) {
      try {
        seekToLiveEdge(video, liveEdgePolicy(deliveryMode).targetLagS);
        // Hand the audio over before play(): still inside the gesture, so an
        // unmuted start is allowed, and the inline sink goes quiet before the
        // native player's first sample instead of overlapping it.
        hooksRef.current.onNativeEnter?.(video);
        // In-gesture play(): succeeds even where a muted autoplay would be
        // blocked (e.g. iOS Low Power Mode), and a paused video is exactly
        // what the native player must not be handed.
        if (video.paused) void video.play()?.catch?.(() => {});
        video.webkitEnterFullscreen();
        // Eagerly, like the state: webkitbeginfullscreen confirms (start() is
        // idempotent), but a late or missing event must not leave it unguarded.
        watchdog.start();
        setState({ fullscreen: true, tier: 'video' });
        return;
      } catch {
        // InvalidStateError (no media yet, etc.) — fall through to tier 3.
      }
    }

    // Tier 3: CSS pseudo-fullscreen. The caller styles its root off `tier`.
    setState({ fullscreen: true, tier: 'pseudo' });
  }, [tier1Available, ref, presentationVideo, watchdog, deliveryMode]);

  return {
    isFullscreen: state.fullscreen,
    tier: state.fullscreen ? state.tier : null,
    toggle,
    // The tier-2 watchdog's counters, for presentationSurface (null on tier-1
    // devices, where it never runs).
    stallRecoveries,
  };
}
