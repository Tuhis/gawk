// Share screen inside a room with cameras (docs/93 D18, revised 2026-12-05):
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

import { createElement, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { log } from '../../../lib/logger';
import { acquireDisplayStream, type DisplayStreamGrant } from '../../../media/capture';
import type { AreaTarget } from '../../../media/area';
import { areaCaptureConfig, DEFAULT_CAPTURE_CONFIG, type CaptureConfig } from '../../../media/types';
import { areaCropSetting } from '../../../state/areaCrop';
import { AreaEditor } from '../../area/AreaEditor';
import { useShareArea } from '../../area/useShareArea';
import { requiresPublishSecret } from '../../../config';
import {
  deliveryFromStore,
  encoderSettingsFromStore,
  useBroadcastSettingsStore,
} from '../../../state/broadcastSettingsStore';
import { selectCertHashList, useTransportStore } from '../../../state/transportStore';
import type { BroadcastSessionLike } from '../../../transport/broadcaster';
import { createBroadcastSession } from '../../broadcaster/workerBroadcastSession';
import { PublishSecretModal, TermsPromptModal } from '../../broadcaster/PublishPrompts';
import { screenShareSupport, unsupportedCopy } from '../../broadcaster/phoneCapture';
import { setBroadcasterLive } from '../../pop/switch';
import { acceptCurrentTerms, hasAcceptedCurrentTerms } from '../../terms/acceptance';
import { SHARE_SECRET_SUBMIT_LABEL, shareFailedNote } from '../roomCopy';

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
  // R102: the shared part of it. Absent: all of it.
  previewArea?: AreaTarget | null;
}

export interface ScreenShareNote {
  text: string;
  note?: string;
}

export interface RoomScreenShare {
  phase: ScreenSharePhase;
  // Set once the broadcast has its ID and resume token.
  shared: SharedScreen | null;
  // Call inside the click: the picker must open in the user gesture.
  start: () => void;
  // R102 (docs/105): the same, sharing part of a screen, and the editor again
  // while it is live. Null when what is shared has no area.
  startPart: () => void;
  changeArea: (() => void) | null;
  // Detach first (the caller's), then end the broadcast.
  stop: () => void;
  // The terms or secret prompt, when one stands before the start, or the
  // area editor.
  prompt: ReactNode;
}

export interface RoomScreenShareOptions {
  // A one-line reason the share did not start or ended badly, for a toast.
  onNote: (note: ScreenShareNote) => void;
}

type Gate = 'terms' | 'secret' | null;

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
  const setNote = useCallback((n: ScreenShareNote) => onNoteRef.current(n), []);
  const [phase, setPhase] = useState<ScreenSharePhase>('idle');
  const [id, setId] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [preview, setPreview] = useState<MediaStream | null>(null);
  const [gate, setGate] = useState<Gate>(null);
  const [secretDraft, setSecretDraft] = useState('');
  const pipelineRef = useRef<BroadcastSessionLike | null>(null);
  const grantRef = useRef<Promise<DisplayStreamGrant> | null>(null);
  const unmountedRef = useRef(false);
  const area = useShareArea(pipelineRef);
  const { begin: beginArea, picked: areaPicked, needed: areaNeeded, confirm: applyArea } = area;
  // This start shares part of a screen, kept through the prompts.
  const partRef = useRef(false);
  // Its area is not chosen yet: the room must not be shown the stream.
  const [choosing, setChoosing] = useState(false);
  // Set by the first stop: a second (the relay's removal of the screen
  // arriving after Stop sharing) asks for nothing more.
  const stoppingRef = useRef(false);
  // Bumped per start: callbacks of a finished share never touch a later one.
  const runRef = useRef(0);

  const reset = useCallback(() => {
    pipelineRef.current = null;
    stoppingRef.current = false;
    grantRef.current = null;
    setId(null);
    setToken(null);
    setPreview(null);
    setPhase('idle');
    setChoosing(false);
    beginArea(false);
  }, [beginArea]);

  const launch = useCallback(async () => {
    if (pipelineRef.current || unmountedRef.current) return;
    // Nothing may be awaited above this line (Safari's user-gesture rule,
    // BroadcasterScreen handleStart).
    const part = partRef.current;
    const captureConfig = part ? areaCaptureConfig(SHARE_CAPTURE_CONFIG, areaCropSetting()) : SHARE_CAPTURE_CONFIG;
    const grant = acquireDisplayStream(captureConfig);
    grant.catch(() => {});
    grantRef.current = grant;
    const run = ++runRef.current;
    const current = () => run === runRef.current && !unmountedRef.current;
    setPhase('starting');
    setChoosing(part);
    beginArea(part);
    const { serverUrl, publishSecret } = useTransportStore.getState();
    const certHashHex = selectCertHashList(useTransportStore.getState());
    let pipeline: BroadcastSessionLike;
    try {
      pipeline = await createBroadcastSession(
        captureConfig,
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
            if (part) {
              areaPicked();
              return;
            }
            setPhase((p) => (p === 'stopping' ? p : 'sharing'));
          },
          onAreaNeeded: () => {
            if (current()) areaNeeded();
          },
          onEncoderConfigured: () => {},
          onCapturePathChosen: () => {},
          onStats: () => {},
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
            setNote(shareFailedNote(err.message));
            // Terminal: release what is left and leave the room as it was.
            void pipelineRef.current?.stop();
            reset();
          },
          // Stop sharing, the browser's own "Stop sharing", or a failure.
          onEnded: () => {
            if (current()) reset();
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
      // A cancelled picker is the person saying no: nothing to report.
      const name = (e as { cause?: { name?: unknown } } | null)?.cause?.name;
      if (name !== 'NotAllowedError' && name !== 'AbortError') {
        log.warn('Screen share did not start:', e);
        setNote(shareFailedNote(e instanceof Error ? e.message : String(e)));
      }
      reset();
    }
  }, [reset, setNote, beginArea, areaPicked, areaNeeded]);

  // Past the terms: the secret where one is called for, else the picker.
  const afterTerms = useCallback(() => {
    if (needsSecret()) {
      setSecretDraft(useTransportStore.getState().publishSecret);
      setGate('secret');
      return;
    }
    setGate(null);
    void launch();
  }, [launch]);

  const startAs = useCallback((part: boolean) => {
    if (phase !== 'idle' || pipelineRef.current) return;
    if (screenShareSupport() === 'none') {
      const copy = unsupportedCopy(typeof navigator === 'undefined' ? '' : navigator.userAgent);
      setNote({ text: copy.title, note: copy.body });
      return;
    }
    partRef.current = part;
    if (!hasAcceptedCurrentTerms()) {
      setGate('terms');
      return;
    }
    afterTerms();
  }, [phase, afterTerms, setNote]);
  const start = useCallback(() => startAs(false), [startAs]);
  const startPart = useCallback(() => startAs(true), [startAs]);

  const stop = useCallback(() => {
    const pipeline = pipelineRef.current;
    if (!pipeline || stoppingRef.current) return;
    stoppingRef.current = true;
    setPhase('stopping');
    // The one deliberate stop: the relay ends the broadcast now, so the room
    // sees it go rather than a frozen frame (docs/79 D9).
    void pipeline.stop({ end: true });
  }, []);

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
    () =>
      id !== null && token !== null && !choosing
        ? {
            broadcastId: id,
            resumeTokenHex: token,
            attachEpoch: epoch,
            preview,
            ...(area.active ? { previewArea: area.target } : {}),
          }
        : null,
    [id, token, epoch, preview, choosing, area.active, area.target],
  );

  const confirmArea = (target: AreaTarget) => {
    if (choosing) {
      setChoosing(false);
      setPhase((p) => (p === 'stopping' ? p : 'sharing'));
    }
    applyArea(target);
  };

  const prompt: ReactNode =
    area.editor && preview
      ? createElement(AreaEditor, {
          key: area.editor,
          stream: preview,
          mode: area.editor,
          current: area.target,
          onConfirm: confirmArea,
          onCancel: choosing ? stop : area.cancel,
          onEnd: stop,
        })
      : gate === 'terms'
      ? createElement(TermsPromptModal, {
          onCancel: () => setGate(null),
          onAccept: () => {
            acceptCurrentTerms();
            afterTerms();
          },
        })
      : gate === 'secret'
        ? createElement(PublishSecretModal, {
            note: null,
            draft: secretDraft,
            onDraftChange: setSecretDraft,
            submitLabel: SHARE_SECRET_SUBMIT_LABEL,
            onCancel: () => setGate(null),
            onSubmit: () => {
              useTransportStore.getState().setPublishSecret(secretDraft.trim());
              setGate(null);
              void launch();
            },
          })
        : null;

  return { phase, shared, start, startPart, changeArea: area.active && !choosing ? area.open : null, stop, prompt };
}
