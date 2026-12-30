import { useCallback, useEffect, useRef, useState } from 'react';
import { BroadcastStartError, type BroadcastSessionLike, type BroadcastStats } from '../../transport/broadcaster';
import { readVisibility } from '../../lib/visibility';
import { createBroadcastSession } from './workerBroadcastSession';
import { acquireDisplayStream, type DisplayStreamGrant } from '../../media/capture';
import type { EncoderConfigured } from '../../media/encoder';
import { DEFAULT_CAPTURE_CONFIG, type CaptureConfig } from '../../media/types';
import {
  deliveryFromStore,
  encoderSettingsFromStore,
  useBroadcastSettingsStore,
} from '../../state/broadcastSettingsStore';
import { resolvedUrlIsDefault, selectCertHashList, useTransportStore } from '../../state/transportStore';
import { DiagnosticsBuffer } from '../../lib/diagnostics';
import { useTelemetryCollector } from '../../lib/useTelemetry';
import type { TelemetryHelloMessage } from '../../transport/wire';
import type { LocalRelayEvent } from '../../transport/local-relay';
import { useWakeLock } from '../../lib/useWakeLock';
import { useFlash } from '../../lib/useFlash';
import { useSlowConnectHint } from '../../lib/slowConnectHint';
import { log } from '../../lib/logger';
import { BACKGROUND_STOP_NOTE, BackgroundWatchdog } from './backgroundWatchdog';
import { leaveUnreachableLocalRelay, noteLocalRelay, willFollowOffers } from '../pop/switch';
import { usePopStore } from '../pop/popStore';
import { isWallHidden } from '../pop/wall';
import { START_CONNECT_ERROR, START_SECRET_HINT, SYSTEM_BLOCKED_ERROR, pickerRefusal } from './captureGuidance';
import { SECRET_MAYBE_REQUIRED_NOTE } from './PublishPrompts';

export type Status = 'idle' | 'connecting' | 'broadcasting' | 'reconnecting' | 'stopping' | 'error';

// System audio is always requested. capture.ts owns the degradation (a
// browser that can't start a source gets a video-only grant, reported as
// audioState 'unavailable'), so there is nothing to decide here. The
// `#/debug/*` surfaces keep plain DEFAULT_CAPTURE_CONFIG, audio absent.
const BROADCASTER_CAPTURE_CONFIG: CaptureConfig = { ...DEFAULT_CAPTURE_CONFIG, audio: true };

// Why a start failed, in the person's terms. Null: no screen was chosen,
// which has a card of its own.
async function startFailureText(e: unknown, grant: Promise<DisplayStreamGrant>, secretSent: boolean): Promise<string | null> {
  // A capture-phase failure has settled the grant.
  if (e instanceof BroadcastStartError && e.phase === 'capture') {
    const refusal = await pickerRefusal(grant);
    if (refusal === 'cancelled') return null;
    if (refusal === 'blocked') return SYSTEM_BLOCKED_ERROR;
  }
  // The browser hides why a dial failed; its own words ("Opening handshake
  // failed.") are in the console.
  if (e instanceof BroadcastStartError && e.phase === 'connect') {
    return secretSent ? `${START_CONNECT_ERROR} ${START_SECRET_HINT}` : START_CONNECT_ERROR;
  }
  return e instanceof Error ? e.message : String(e);
}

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

// The broadcast itself: the publish session, what it reports (status,
// stats, the encoder, the ID and its resume token), its telemetry and
// diagnostics, and the preview <video> that shows its capture. A restart
// reclaims the previous broadcast ID and falls back to minting a new one.
export function usePublishSession({
  leaveRoomWithBroadcast,
  mayReclaim,
  askForSecret,
}: {
  // Any end of the broadcast takes the page out of its room
  // (useBroadcastRoomState), which keeps the room to rejoin. `stopped`: the relay was
  // told, so the broadcast is over there too.
  leaveRoomWithBroadcast: (stopped: boolean) => void;
  // False when the old broadcast ID may still be in a room this start is not
  // going to: it starts under a new one.
  mayReclaim: () => boolean;
  // A secret-less connect to a non-default relay failed: ask for one.
  askForSecret: (draft: string, note: string | null) => void;
}) {
  const pipelineRef = useRef<BroadcastSessionLike | null>(null);
  const unmountedRef = useRef(false);
  // Stop was pressed with the relay there to hear it: the broadcast is over
  // on the relay too. A Stop while reconnecting reaches no one.
  const stoppedRef = useRef(false);
  const connectedRef = useRef(false);
  // The display grant of the latest start. The screen owns it (handleStart
  // requests it in the click), so the unmount cleanup releases it: leaving
  // mid-connect stops a session that never consumed it and whose start()
  // never settles, and the share indicator would otherwise stay on.
  const grantRef = useRef<Promise<DisplayStreamGrant> | null>(null);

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
  // The relay has answered this start. 'connecting' outlasts the connect: it
  // also covers the time spent in the screen picker.
  const [relayAnswered, setRelayAnswered] = useState(false);
  const slowHint = useSlowConnectHint(status === 'connecting' && !relayAnswered, status === 'error');
  const [broadcastId, setBroadcastId] = useState<string | null>(null);
  const [reclaimFailedNote, setReclaimFailedNote] = useState<string | null>(null);
  // The hidden-tab watchdog (backgroundWatchdog.ts): the page ends its own
  // broadcast after five minutes hidden with no frame encoded, and the note
  // explains the stop on the card the broadcaster comes back to.
  const watchdogRef = useRef(new BackgroundWatchdog());
  // The browser's share prompt is open: the page waits for an answer there.
  const [pickerOpen, setPickerOpen] = useState(false);
  // The last start ended there, with no screen chosen.
  const [pickerCancelled, setPickerCancelled] = useState(false);
  const [backgroundStopNote, setBackgroundStopNote] = useState<string | null>(null);
  const [resumeAttempt, setResumeAttempt] = useState<number | null>(null);
  // The relay-minted resume token, kept next to the broadcast ID (a ref, not
  // state — nothing renders it) so a manual restart can reclaim.
  const resumeTokenRef = useRef<string | null>(null);
  // The server that named the broadcast. Its ID and resume token mean nothing
  // to another server, and a party's local relay must not see home's
  // (docs/76 §8), so only a Start on this server reclaims.
  const broadcastServerRef = useRef<string | null>(null);
  // The resume token is a ref (nothing renders it); this mirrors "the token
  // has arrived" for the pending-room effect (useBroadcastRoomActions).
  const [resumeReady, setResumeReady] = useState(false);
  // Bumped on every publish auto-resume so the room view re-sends Attach.
  const [attachEpoch, setAttachEpoch] = useState(0);
  const [statsCopied, flashStatsCopied] = useFlash(1800);

  // Rolling stat samples backing "Copy diagnostics" + the sent bitrate.
  const diagRef = useRef(new DiagnosticsBuffer<BroadcastStats>());

  // The send-side telemetry collector samples the same objects the overlay
  // renders and the diagnostics buffer holds — a pipe, not a measurement.
  const telemetry = useTelemetryCollector<BroadcastStats>('broadcaster');

  // A callback ref: the plain stage and the room's stage each mount their own
  // preview <video>, and every one of them needs the capture.
  const videoRef = useCallback(
    (el: HTMLVideoElement | null) => {
      if (!el) return;
      el.srcObject = sourceStream;
      if (sourceStream) void el.play().catch(() => { /* autoplay races on mount */ });
    },
    [sourceStream],
  );

  const showStartFailure = useCallback(
    async (e: unknown, grant: Promise<DisplayStreamGrant>, secretSent: boolean) => {
      const text = await startFailureText(e, grant, secretSent);
      if (unmountedRef.current) return;
      setPickerCancelled(text === null);
      setError(text);
      setStatus(text === null ? 'idle' : 'error');
    },
    [],
  );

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
    const answered = () => {
      if (grantRef.current === grant && !unmountedRef.current) setPickerOpen(false);
    };
    grant.then(answered, answered);
    grantRef.current = grant;
    setPickerOpen(true);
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
    setRelayAnswered(false);
    liveRef.current = false;
    setStats(null);
    setEncoderInfo(null);
    // Fresh sample window per broadcast: the pipeline's cumulative counters
    // restart at zero, and mixing sessions would poison the derived rates.
    diagRef.current = new DiagnosticsBuffer<BroadcastStats>();
    watchdogRef.current.reset();
    setBackgroundStopNote(null);
    setPickerCancelled(false);

    const makeCallbacks = (afterFailedReclaim: boolean) => ({
      onSourceStream: (s: MediaStream) => {
        liveRef.current = true;
        connectedRef.current = true;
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
        broadcastServerRef.current = serverUrl;
        setRelayAnswered(true);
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
        connectedRef.current = false;
        telemetry.event('reconnect', `attempt ${info.attempt}`);
        setResumeAttempt(info.attempt);
        setStatus('reconnecting');
      },
      onResumed: () => {
        connectedRef.current = true;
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
        leaveRoomWithBroadcast(stoppedRef.current);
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
    stoppedRef.current = false;
    let activeId = broadcastId;
    let triedReclaim = false;
    if (activeId && (broadcastServerRef.current !== serverUrl || !mayReclaim())) {
      setBroadcastId(null);
      resumeTokenRef.current = null;
      setResumeReady(false);
      activeId = null;
    }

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
          leaveRoomWithBroadcast(false);
          await showStartFailure(e, grant, publishSecret !== '');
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
      leaveRoomWithBroadcast(false);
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
        askForSecret('', SECRET_MAYBE_REQUIRED_NOTE);
        return;
      }
      await showStartFailure(e, grant, publishSecret !== '');
    }
  }, [broadcastId, telemetry, leaveRoomWithBroadcast, mayReclaim, askForSecret]);

  const handleStop = useCallback(async () => {
    if (!pipelineRef.current) return;
    stoppedRef.current = connectedRef.current;
    setStatus('stopping');
    // The one deliberate Stop: the relay ends the broadcast now, so viewers
    // see the ended card instead of a frozen frame (docs/79 D9).
    await pipelineRef.current.stop({ end: true });
  }, []);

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
    void navigator.clipboard?.writeText(json).then(flashStatsCopied);
  }, [broadcastId, encoderInfo, flashStatsCopied]);
  // The sent bitrate, from the diagnostics window's byte counter.
  const bitrateBps = () => {
    const bytesRate = diagRef.current.rate((s) => s.bytesSent);
    return bytesRate == null ? null : bytesRate * 8;
  };

  return {
    pipelineRef,
    videoRef,
    status,
    sourceStream,
    stats,
    encoderInfo,
    error,
    errorWhileLive,
    slowHint,
    broadcastId,
    reclaimFailedNote,
    backgroundStopNote,
    pickerOpen,
    pickerCancelled,
    resumeAttempt,
    resumeTokenRef,
    resumeReady,
    attachEpoch,
    handleStart,
    handleStop,
    copyDiagnostics,
    statsCopied,
    bitrateBps,
  };
}
