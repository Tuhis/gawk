// The hidden <video> behind iPhone native fullscreen, as a hook: the presenter
// that feeds it, its arming, and which output is heard while the native player
// is up. The single viewer and a room's tiles (docs/44) share it;
// useFullscreen takes the element it returns.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ViewerDeliveryMode } from '../../transport/resilient';
import { MsePresenter } from './msePresentation';
import type { AudioState, PresentationState, ViewerStatus } from './useViewerConnection';
import styles from './viewer.module.css';

export interface NativePresentationOptions {
  // No element fullscreen here (effectively an iPhone).
  gated: boolean;
  // Whether this stream is the one a fullscreen tap would present. Turning it
  // off stops the muxing and frees the buffered media, so a room pays for one
  // stream only.
  wanted?: boolean;
  status: ViewerStatus;
  presentation: PresentationState;
  audio: AudioState;
  deliveryMode: ViewerDeliveryMode;
  // The inline sink's own silence, for another reason than the native player
  // (a room's focus mode).
  suppressed?: boolean;
  // A level and mute above the stream's own (a room's master), which the
  // native player does not pass through.
  outputVolume?: number;
  outputMuted?: boolean;
}

export function useNativePresentation({
  gated,
  wanted = true,
  status,
  presentation,
  audio,
  deliveryMode,
  suppressed = false,
  outputVolume = 1,
  outputMuted = false,
}: NativePresentationOptions) {
  const { probe, audioProbe, arm: armMux, disarm: disarmMux, setSegmentSink } = presentation;
  const probed = probe?.supported === true;
  // True once the muxed audio track is what the native player will output —
  // which is when the inline sink must go quiet and the hidden element must be
  // audible.
  const nativeAudio = audioProbe?.supported === true;
  const audioMimeRef = useRef<string | null>(null);
  audioMimeRef.current = audioProbe?.mime ?? null;
  const deliveryModeRef = useRef(deliveryMode);
  deliveryModeRef.current = deliveryMode;

  // The main-thread presenter — MMS + SourceBuffer behind the hidden <video>.
  // Created lazily on the gated path only; survives re-renders in a ref (its
  // cached init segment is what lets a remounted video element re-prime
  // without a worker round-trip).
  const presenterRef = useRef<MsePresenter | null>(null);
  const [armed, setArmed] = useState(false);

  // Pre-arm at `watching`, not lazily on the fullscreen tap —
  // webkitEnterFullscreen must run synchronously inside the gesture on a
  // video that already has media, and the MMS arm chain (mux → transfer →
  // append → metadata) is async.
  useEffect(() => {
    if (!gated || !wanted || status !== 'watching' || !probed) return;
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
    // Deliberately no cleanup that unregisters the sink. The worker muxer
    // emits its init segment exactly once per arm and survives reconnects,
    // while this effect re-runs whenever `status` leaves 'watching' — so
    // clearing the sink here opens a window in which that one init can be
    // posted with nobody to receive it, after which the presenter drops every
    // media segment for want of it, with no error anywhere. The sink is
    // cleared with the presenter instead, below.
  }, [gated, wanted, status, probed, armMux, setSegmentSink]);

  // Hand the presenter the audio mime the moment the tier is known — both
  // SourceBuffers must be created before the first init segment is appended,
  // so this cannot wait for the first audio segment.
  useEffect(() => {
    presenterRef.current?.setExpectedAudioMime(audioProbe?.mime ?? null);
  }, [audioProbe]);

  // The live-edge cushion follows the delivery mode (liveEdge.ts): created
  // presenters take it above, existing ones on change.
  useEffect(() => {
    presenterRef.current?.setDeliveryMode(deliveryMode);
  }, [deliveryMode]);

  // Teardown on unmount, and when this stream is no longer the one wanted.
  // The next arm starts a fresh muxer, and with it a fresh init segment. (On
  // StrictMode's synchronous initial cleanup→remount nothing exists yet —
  // arming starts at `watching`.)
  useEffect(() => {
    if (!wanted) return;
    return () => {
      setSegmentSink(null);
      if (!presenterRef.current) return;
      presenterRef.current.dispose();
      presenterRef.current = null;
      disarmMux();
      setArmed(false);
    };
  }, [wanted, setSegmentSink, disarmMux]);

  // State (not a ref) so the effects and useFullscreen re-run when the element
  // mounts. Kept loaded-but-paused near live until the in-gesture play, so
  // there is no continuous dual decode while inline.
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  useEffect(() => {
    const presenter = presenterRef.current;
    if (!video || !presenter) return;
    presenter.attach(video);
    return () => presenter.detach();
  }, [video, armed]);

  // The audio handoff. Only one output may be audible at a time — the inline
  // AudioWorklet sink (paced to the inline canvas) and the native player
  // (paced by its own MSE playhead) are independently clocked, so both at once
  // is an echo, not stereo. Video-only muxing (probe refused, or a broadcast
  // without audio) leaves the inline sink alone: the native player is then
  // silent by construction, and suppressing it would make fullscreen mute.
  const setSuppressed = audio.setSuppressed;
  const handedOverRef = useRef(false);
  const suppressedRef = useRef(suppressed);
  suppressedRef.current = suppressed;
  useEffect(() => {
    setSuppressed(suppressed || handedOverRef.current);
  }, [suppressed, setSuppressed]);
  const onNativeEnter = useCallback(() => {
    if (!nativeAudio) return;
    handedOverRef.current = true;
    setSuppressed(true);
  }, [nativeAudio, setSuppressed]);
  const onNativeExit = useCallback(() => {
    handedOverRef.current = false;
    setSuppressed(suppressedRef.current);
  }, [setSuppressed]);
  // An element that goes away mid-fullscreen never reports its exit.
  useEffect(() => {
    if (!video) return;
    return () => {
      if (handedOverRef.current) onNativeExit();
    };
  }, [video, onNativeExit]);

  // The native player has no access to the page's volume controls, so mirror
  // them onto the element. iOS ignores `volume`, so a level of 0 also mutes.
  const volume = audio.volume * outputVolume;
  useEffect(() => {
    if (!video) return;
    try {
      video.volume = volume;
    } catch {
      // volume is best-effort — iOS honors the hardware switch regardless
    }
  }, [video, volume]);

  // Exists only on gated devices once armed AND while the probe still passes:
  // a mid-view codec change to a VP broadcast flips the probe false, and
  // keeping the ready video mounted would let the next tap native-present
  // stale frozen content instead of falling to pseudo. Hidden by
  // size/position, never display:none (that breaks webkitEnterFullscreen).
  // Loaded but NOT autoplaying.
  const element: ReactNode =
    gated && wanted && armed && probed ? (
      <video
        ref={setVideo}
        className={styles.presentationVideo}
        playsInline
        // Muted unless the muxed audio track is what the native player will
        // output — declarative so React owns it, and correct before the tap
        // because the inputs are known in advance (an unmuted element is
        // silent anyway while it sits paused inline).
        muted={!nativeAudio || audio.muted || outputMuted || volume === 0}
        aria-hidden="true"
      />
    ) : null;

  return { video, element, armed, presenterRef, onNativeEnter, onNativeExit };
}
