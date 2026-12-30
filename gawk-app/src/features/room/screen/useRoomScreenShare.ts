// Share screen inside a room (docs/93 D18, revised 2026-12-05; since
// 2026-12-30 every room's "Start streaming here", docs/44 §4.8):
// the call bar's Share screen publishes the screen from the room view itself,
// so the call goes on. It used to be "Start streaming here", a hop to
// #/broadcast: the room view unmounted, which closed voice and the camera,
// and the person landed on the broadcaster's start card, out of the call.
//
// Here the picker opens inside the click, the broadcast is minted on the
// resolved relay exactly as the broadcaster page mints one (the same session
// factory, ladder, encoder settings and delivery), and the room view attaches
// it through the room session it already has (RoomView's attach effect, via
// `own`). Stop sharing — the call bar's button or the browser's own "Stop
// sharing" — detaches and ends the broadcast; the room, voice and camera stay.
//
// The gates are the broadcaster page's: the terms once per version, then the
// publish secret where the resolved server calls for one. Their modals are
// returned for the room view to render; each continue is a click, so the
// picker still opens inside a user gesture.

import { createElement, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { log } from '../../../lib/logger';
import { acquireDisplayStream, type DisplayStreamGrant } from '../../../media/capture';
import { DEFAULT_CAPTURE_CONFIG, type CaptureConfig } from '../../../media/types';
import { requiresPublishSecret } from '../../../config';
import {
  deliveryFromStore,
  encoderSettingsFromStore,
  useBroadcastSettingsStore,
} from '../../../state/broadcastSettingsStore';
import { selectCertHashList, useTransportStore } from '../../../state/transportStore';
import { roomHasCameras, useRoomStore } from '../../../state/roomStore';
import { BroadcastStartError, type BroadcastSessionLike, type BroadcastStats } from '../../../transport/broadcaster';
import type { EncoderConfigured } from '../../../media/encoder';
import { useTelemetryCollector } from '../../../lib/useTelemetry';
import { useWakeLock } from '../../../lib/useWakeLock';
import { readVisibility } from '../../../lib/visibility';
import { DiagnosticsBuffer } from '../../../lib/diagnostics';
import { BackgroundWatchdog } from '../../broadcaster/backgroundWatchdog';
import { useBroadcastDiagnostics } from '../../broadcaster/useBroadcastDiagnostics';
import { adoptAdvertisedUrl } from '../telemetryConsent';
import { createBroadcastSession } from '../../broadcaster/workerBroadcastSession';
import { pickerRefusal } from '../../broadcaster/captureGuidance';
import { PickerWaitModal } from '../../broadcaster/PickerWait';
import { PublishSecretModal, TermsPromptModal } from '../../broadcaster/PublishPrompts';
import { screenShareSupport, unsupportedCopy } from '../../broadcaster/phoneCapture';
import { setBroadcasterLive } from '../../pop/switch';
import { acceptCurrentTerms, hasAcceptedCurrentTerms } from '../../terms/acceptance';
import {
  HIDDEN_STOPPED,
  PUBLISH_SECRET_REFUSED,
  SHARE_BLOCKED_NOTE,
  SHARE_NOTHING_NOTE,
  SHARE_SECRET_SUBMIT_LABEL,
  shareFailedNote,
  type ShareNote,
} from '../roomCopy';

// The broadcaster page's capture: the screen with its sound.
const SHARE_CAPTURE_CONFIG: CaptureConfig = { ...DEFAULT_CAPTURE_CONFIG, audio: true };

// - 'idle': not sharing.
// - 'starting': the picker is open, or the broadcast is connecting.
// - 'sharing': the screen is live (its attach follows once the room has it).
// - 'stopping': Stop sharing was pressed; the broadcast is ending.
export type ScreenSharePhase = 'idle' | 'starting' | 'sharing' | 'stopping';

// What the room view attaches: the running broadcast and its proof.
export interface SharedScreen {
  broadcastId: string;
  resumeTokenHex: string;
  attachEpoch: number;
  preview: MediaStream | null;
}

export interface RoomScreenShare {
  phase: ScreenSharePhase;
  // Set once a screen is chosen and the broadcast has its ID and resume
  // token: the relay names it while the picker is still open, and a room
  // must not list a screen that may never come.
  shared: SharedScreen | null;
  // Call inside the click: the picker must open in the user gesture.
  start: () => void;
  // Give up on a start that is not live yet.
  cancel: () => void;
  // Detach first (the caller's), then end the broadcast.
  stop: () => void;
  // The terms or secret prompt standing before the start, or the word that
  // the browser is asking what to share.
  prompt: ReactNode;
  // What the own stream's Settings and Stats need (useShareControls).
  pipelineRef: RefObject<BroadcastSessionLike | null>;
  stats: BroadcastStats | null;
  encoderInfo: EncoderConfigured | null;
  bitrateBps: () => number | null;
  copyDiagnostics: () => void;
  statsCopied: boolean;
}

export interface RoomScreenShareOptions {
  // A one-line reason the share did not start or ended badly, for a toast.
  onNote: (note: ShareNote) => void;
}

type Gate = 'terms' | 'secret' | null;

// Says it once the page is visible again: a toast shown to a hidden tab is
// gone before anyone sees it.
function whenVisible(fn: () => void): void {
  if (document.visibilityState === 'visible') {
    fn();
    return;
  }
  const onChange = () => {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', onChange);
    fn();
  };
  document.addEventListener('visibilitychange', onChange);
}

// Whether the resolved server wants a publish secret before a publish: the
// broadcaster page's rule (BroadcasterScreen proceedStart). Starting a call
// asks the same question (CallStarter, docs/95 D3 b).
export function needsSecret(): boolean {
  const { publishSecret, resolvedSource } = useTransportStore.getState();
  if (resolvedSource === 'pop') return false;
  if (resolvedSource === 'default') return requiresPublishSecret();
  return publishSecret === '';
}

function releaseGrant(grant: Promise<DisplayStreamGrant>): void {
  void grant.then(
    (g) => g.stream.getTracks().forEach((t) => t.stop()),
    () => {},
  );
}

export function useRoomScreenShare({ onNote }: RoomScreenShareOptions): RoomScreenShare {
  const onNoteRef = useRef(onNote);
  onNoteRef.current = onNote;
  const setNote = useCallback((n: ShareNote) => onNoteRef.current(n), []);
  const [phase, setPhase] = useState<ScreenSharePhase>('idle');
  const [id, setId] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [preview, setPreview] = useState<MediaStream | null>(null);
  const [gate, setGate] = useState<Gate>(null);
  // The browser's share prompt is open.
  const [pickerOpen, setPickerOpen] = useState(false);
  const [secretDraft, setSecretDraft] = useState('');
  const [secretNote, setSecretNote] = useState<string | null>(null);
  const pipelineRef = useRef<BroadcastSessionLike | null>(null);
  const grantRef = useRef<Promise<DisplayStreamGrant> | null>(null);
  const unmountedRef = useRef(false);
  // Set by the first stop: a second (the relay's removal of the screen
  // arriving after Stop sharing) asks for nothing more.
  const stoppingRef = useRef(false);
  // Bumped per start: callbacks of a finished share never touch a later one.
  const runRef = useRef(0);

  // The relay refused a start that carried a publish secret: ask again next
  // time, even where a stored one would skip the question.
  const secretDoubtedRef = useRef(false);
  const [stats, setStats] = useState<BroadcastStats | null>(null);
  const [encoderInfo, setEncoderInfo] = useState<EncoderConfigured | null>(null);
  const { diagRef, bitrateBps, copyDiagnostics, statsCopied } = useBroadcastDiagnostics(id, encoderInfo);
  const telemetry = useTelemetryCollector<BroadcastStats>('broadcaster');
  const watchdogRef = useRef(new BackgroundWatchdog());
  useWakeLock(phase === 'sharing');

  const reset = useCallback(() => {
    pipelineRef.current = null;
    setStats(null);
    setEncoderInfo(null);
    stoppingRef.current = false;
    grantRef.current = null;
    setId(null);
    setToken(null);
    setPreview(null);
    setPickerOpen(false);
    setPhase('idle');
  }, []);

  const launch = useCallback(async () => {
    if (pipelineRef.current || unmountedRef.current) return;
    // Nothing may be awaited above this line (Safari's user-gesture rule,
    // BroadcasterScreen handleStart).
    const grant = acquireDisplayStream(SHARE_CAPTURE_CONFIG);
    grantRef.current = grant;
    const run = ++runRef.current;
    const current = () => run === runRef.current && !unmountedRef.current;
    const answered = () => {
      if (current()) setPickerOpen(false);
    };
    grant.then(answered, answered);
    setPickerOpen(true);
    setPhase('starting');
    // A room that isn't a call: this is the broadcaster page's stream, so it
    // reports, shows stats and ends when long hidden as one started there
    // does. A call's share does none of these (docs/97 §6).
    const streamRoom = !roomHasCameras(useRoomStore.getState().snapshot);
    diagRef.current = new DiagnosticsBuffer<BroadcastStats>();
    watchdogRef.current.reset();
    const { serverUrl, publishSecret } = useTransportStore.getState();
    const certHashHex = selectCertHashList(useTransportStore.getState());
    let pipeline: BroadcastSessionLike;
    try {
      pipeline = await createBroadcastSession(
        SHARE_CAPTURE_CONFIG,
        serverUrl,
        // Never follows a PoP offer: the room's own session decides where
        // this page is, and a live broadcast is never moved (docs/76 43.3).
        // The browser's own "Stop sharing" ends the broadcast, as the
        // call bar's does: nothing reclaims a room's share.
        { certHashHex, publishSecret, followOffers: false, endOnSourceEnded: true },
        {
          onSourceStream: (s) => {
            if (!current()) return;
            setPreview(s);
            setPhase((p) => (p === 'stopping' ? p : 'sharing'));
          },
          onEncoderConfigured: (info) => {
            if (current()) setEncoderInfo(info);
          },
          onCapturePathChosen: () => {},
          onStats: (s) => {
            if (!streamRoom || !current()) return;
            const next: BroadcastStats = { ...s, ...readVisibility() };
            diagRef.current.push(next);
            telemetry.sample(next);
            setStats(next);
            if (watchdogRef.current.sample(next.documentHidden === true, next.encodedFrames, Date.now())) {
              telemetry.event('background-stop');
              whenVisible(() => {
                if (!unmountedRef.current) setNote(HIDDEN_STOPPED);
              });
              void pipelineRef.current?.stop({ end: true });
            }
          },
          onTelemetryHello: (hello) => {
            if (streamRoom && current()) telemetry.begin(hello);
          },
          onTelemetryEndpoint: (url) => {
            if (streamRoom && current()) adoptAdvertisedUrl(telemetry, url);
          },
          onReconnecting: (info) => {
            if (streamRoom && current()) telemetry.event('reconnect', `attempt ${info.attempt}`);
          },
          onBroadcastId: (bid) => {
            if (current()) setId(bid);
          },
          onResumeToken: (t) => {
            if (current()) setToken(t);
          },
          // The relay's grace GC may have dropped the attachment while the
          // publisher was away: the room view re-sends Attach (idempotent).
          onResumed: () => {
            if (current()) setEpoch((e) => e + 1);
          },
          onError: (err) => {
            if (!current()) return;
            log.warn('Screen share failed:', err);
            telemetry.event('error', err.message);
            telemetry.finish();
            setNote(shareFailedNote(err.message));
            // Terminal: release what is left and leave the room as it was.
            void pipelineRef.current?.stop();
            reset();
          },
          // Stop sharing, the browser's own "Stop sharing", or a failure.
          onEnded: () => {
            if (!current()) return;
            telemetry.event('ended');
            telemetry.finish();
            reset();
          },
        },
        undefined,
        grant,
      );
    } catch (e) {
      releaseGrant(grant);
      if (current()) {
        setNote(shareFailedNote(e instanceof Error ? e.message : String(e)));
        reset();
      }
      return;
    }
    if (!current()) {
      void pipeline.stop();
      return;
    }
    const { resolutionSelection, framerateSelection } = useBroadcastSettingsStore.getState();
    pipeline.setLadder(resolutionSelection, framerateSelection);
    pipeline.setEncoderSettings(encoderSettingsFromStore());
    pipeline.setDelivery(deliveryFromStore());
    pipelineRef.current = pipeline;
    try {
      await pipeline.start();
    } catch (e) {
      releaseGrant(grant);
      if (!current()) return;
      telemetry.finish();
      // A capture-phase failure has settled the grant.
      const refusal = e instanceof BroadcastStartError && e.phase === 'capture' ? await pickerRefusal(grant) : null;
      if (!current()) return;
      if (refusal === 'cancelled') setNote(SHARE_NOTHING_NOTE);
      else if (refusal === 'blocked') setNote(SHARE_BLOCKED_NOTE);
      else {
        log.warn('Screen share did not start:', e);
        if (e instanceof BroadcastStartError && e.phase === 'connect' && publishSecret !== '') {
          // Ask again, over the room as it was: nothing is running.
          secretDoubtedRef.current = true;
          setSecretDraft(publishSecret);
          setSecretNote(PUBLISH_SECRET_REFUSED);
          setGate('secret');
        } else {
          setNote(shareFailedNote(e instanceof Error ? e.message : String(e)));
        }
      }
      reset();
    }
  }, [reset, setNote, diagRef, telemetry]);

  // Past the terms: the secret where one is called for, else the picker.
  const afterTerms = useCallback(() => {
    if (needsSecret() || (secretDoubtedRef.current && useTransportStore.getState().resolvedSource !== 'pop')) {
      setSecretDraft(useTransportStore.getState().publishSecret);
      setSecretNote(null);
      setGate('secret');
      return;
    }
    setGate(null);
    void launch();
  }, [launch]);

  const start = useCallback(() => {
    if (phase !== 'idle' || pipelineRef.current) return;
    if (screenShareSupport() === 'none') {
      const copy = unsupportedCopy(typeof navigator === 'undefined' ? '' : navigator.userAgent);
      setNote({ text: copy.title, note: copy.body });
      return;
    }
    if (!hasAcceptedCurrentTerms()) {
      setGate('terms');
      return;
    }
    afterTerms();
  }, [phase, afterTerms, setNote]);

  const stop = useCallback(() => {
    const pipeline = pipelineRef.current;
    if (!pipeline || stoppingRef.current) return;
    stoppingRef.current = true;
    setPhase('stopping');
    // The one deliberate stop: the relay ends the broadcast now, so the room
    // sees it go rather than a frozen frame (docs/79 D9).
    void pipeline.stop({ end: true });
  }, []);

  // Give up on a start: the wait for the connection, or for the browser's
  // prompt, which the page cannot close. Whatever is still chosen there is
  // released, and this run's callbacks are dead.
  const cancel = useCallback(() => {
    runRef.current++;
    void pipelineRef.current?.stop({ end: true });
    if (grantRef.current) releaseGrant(grantRef.current);
    // The relay may have been reached behind the prompt.
    telemetry.finish();
    reset();
  }, [reset, telemetry]);

  // A live broadcast is never moved to a PoP (docs/76 item 43.3). Only a
  // share reports: the broadcaster page embeds this view and reports its own.
  const live = phase !== 'idle';
  const reportedRef = useRef(false);
  useEffect(() => {
    if (live === reportedRef.current) return;
    reportedRef.current = live;
    setBroadcasterLive(live);
  }, [live]);

  // Leaving the room ends the share.
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      const pipeline = pipelineRef.current;
      if (pipeline) void pipeline.stop({ end: true });
      else if (grantRef.current) releaseGrant(grantRef.current);
      if (reportedRef.current) setBroadcasterLive(false);
    };
  }, []);

  const shared = useMemo<SharedScreen | null>(
    () => (id !== null && token !== null && phase !== 'starting' ? { broadcastId: id, resumeTokenHex: token, attachEpoch: epoch, preview } : null),
    [id, token, epoch, preview, phase],
  );

  const prompt: ReactNode =
    gate === 'terms'
      ? createElement(TermsPromptModal, {
          onCancel: () => setGate(null),
          onAccept: () => {
            acceptCurrentTerms();
            afterTerms();
          },
        })
      : gate === 'secret'
        ? createElement(PublishSecretModal, {
            note: secretNote,
            draft: secretDraft,
            onDraftChange: setSecretDraft,
            submitLabel: SHARE_SECRET_SUBMIT_LABEL,
            onCancel: () => setGate(null),
            onSubmit: () => {
              secretDoubtedRef.current = false;
              useTransportStore.getState().setPublishSecret(secretDraft.trim());
              setGate(null);
              void launch();
            },
          })
        : pickerOpen && phase === 'starting'
          ? createElement(PickerWaitModal, { onCancel: cancel })
          : null;

  return { phase, shared, start, cancel, stop, prompt, pipelineRef, stats, encoderInfo, bitrateBps, copyDiagnostics, statsCopied };
}
