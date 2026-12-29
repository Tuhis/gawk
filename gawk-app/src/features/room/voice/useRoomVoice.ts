// The React glue of room voice (R79): one VoiceController per room view,
// created on mount and disposed with it, publishing into useVoiceStore. It
// acts only on explicit events — the Join / Leave / mute clicks, the
// push-to-talk key's own keydown/keyup — never on a re-render (CODE-REVIEW's
// effect rule); the room session's commands and the mixer are read through
// refs.

import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';
import { isEditable } from '../../../lib/useHotkey';
import { webTransportInit } from '../../../transport/connection';
import { selectCertHashList, useTransportStore } from '../../../state/transportStore';
import { roomHasVoice, useRoomStore } from '../../../state/roomStore';
import { useBlockStore } from '../../report/blockStore';
import { blockMatcherNow } from '../../report/useBlockMatcher';
import type { RoomAudioMixer } from '../roomAudio';
import type { RoomCommands, RoomVoiceEvents } from '../useRoomSession';
import { VoiceController, type RoomVoiceReadiness, type VoiceMeter } from './voiceController';
import { VoiceCapture } from './voiceCapture';
import { VoicePlayback, realPlaybackDeps } from './voicePlayback';
import { VoicePlayout, realPlayoutDeps } from './voicePlayoutEngine';
import type { PlayoutSpeakerStats } from './voicePlayout';
import { VoiceSession } from './voiceSession';
import { useVoiceStore } from './voiceStore';
import {
  DEFAULT_LEVEL_THRESHOLD_DB,
  DEFAULT_NOISE_MODE,
  DEFAULT_SPEECH_THRESHOLD,
  clampLevelThresholdDb,
  clampSpeechThreshold,
  clearAudioPrefs,
  loadSpeakerVolume,
  saveLevelThresholdDb,
  saveNoiseMode,
  savePttKey,
  saveSpeakerVolume,
  saveSpeechThreshold,
  loadSpeechLevel,
  saveSpeechLevel,
  saveTalkMode,
  validPttKey,
  type NoiseMode,
  type TalkMode,
} from './voicePrefs';

export interface VoiceActions {
  join: (listenOnly: boolean) => void;
  // R91 (docs/95 D7): from listening (or from outside voice) to talking,
  // unmuted; a microphone that cannot be opened leaves voice listening.
  // True once the microphone is open (VoiceController.unmuteFromListening).
  unmute: () => Promise<boolean>;
  leave: () => void;
  retry: () => void;
  setMuted: (muted: boolean) => void;
  setDeafened: (deafened: boolean) => void;
  setTalkMode: (mode: TalkMode) => void;
  setPttHeld: (held: boolean) => void;
  setPttKey: (code: string) => void;
  // `volume` is what persists per name (D22); `muted` is this session's
  // per-person mute, applied to the gain only and never saved.
  setSpeakerVolume: (session: number, mumbleName: string, volume: number, muted: boolean) => void;
  // Whether this visit muted the person, for a roster row being (re)built.
  isSpeakerMuted: (mumbleName: string) => boolean;
  // The Audio section (R80, docs/81 D15, D17): each applies live and saves.
  setNoiseMode: (mode: NoiseMode) => void;
  setSpeechThreshold: (on: number) => void;
  setLevelThresholdDb: (db: number) => void;
  setHearSelf: (on: boolean) => void;
  resetAudio: () => void;
  meter: () => VoiceMeter | null;
}

export function roomVoiceReadiness(): RoomVoiceReadiness {
  const { status, snapshot } = useRoomStore.getState();
  if (status === 'reconnecting' || status === 'connecting') return 'waiting';
  if (status === 'joined') return roomHasVoice(snapshot) ? 'ready' : 'gone';
  return 'gone';
}

// Typing in a field is not talking (isEditable). A focused checkbox or slider
// is not typing — R86's What to show leaves focus on one — so the PTT key
// talks there, except a key the control uses itself: Space ticks a checkbox
// or radio, the arrows, Page and Home/End move a slider.
function controlKey(target: EventTarget | null, code: string): boolean {
  const el = target as HTMLInputElement | null;
  if (!el || el.tagName !== 'INPUT') return false;
  if (el.type === 'range') return /^(Arrow|Page|Home|End)/.test(code);
  return (el.type === 'checkbox' || el.type === 'radio') && code === 'Space';
}

function speakerName(session: number): string | null {
  return useRoomStore.getState().voiceRoster?.find((e) => e.session === session)?.name ?? null;
}

// R100 (docs/103 D18): a voice roster entry matching a blocked participant
// or voice session is muted at playout on this device. Its audio still
// arrives from the bridge; only the gain is zero.
export function speakerBlocked(session: number): boolean {
  const { voiceRoster, snapshot } = useRoomStore.getState();
  const entry = voiceRoster?.find((e) => e.session === session);
  if (!entry || !snapshot) return false;
  return blockMatcherNow(snapshot.code).voice(entry);
}

export function useRoomVoice({
  mixerRef,
  commandsRef,
}: {
  mixerRef: RefObject<RoomAudioMixer | null>;
  commandsRef: RefObject<RoomCommands | null>;
}): { actions: VoiceActions; events: RoomVoiceEvents; playoutStats: () => PlayoutSpeakerStats[] } {
  const ctrlRef = useRef<VoiceController | null>(null);
  // This visit's per-person mutes, by Mumble name. Never saved (D22 persists
  // the volume, not the mute), and read by every speaker as it is built, so
  // a mute holds for a speaker that first talks, returns after the idle
  // release, or comes back after a rejoin — not only for the sink alive when
  // the toggle was clicked.
  const mutedRef = useRef(new Set<string>());

  useEffect(() => {
    const store = useVoiceStore.getState();
    store.reset();
    const ctrl = new VoiceController(
      {
        sendVoiceJoin: () => commandsRef.current?.voiceJoin() ?? false,
        roomReadiness: roomVoiceReadiness,
        subscribeRoom: (fn) => useRoomStore.subscribe(fn),
        // The same pins every relay session dials with: in the dev stack the
        // bridge serves the relay's certificate.
        webTransportInit: () => webTransportInit({ certHashHex: selectCertHashList(useTransportStore.getState()) }),
        createSession: (opts, cb) => new VoiceSession(opts, cb),
        createCapture: (cb, noise) => new VoiceCapture(cb, undefined, noise),
        captureContext: () => {
          const context = mixerRef.current?.context() ?? null;
          return context ? { context } : null;
        },
        // The playout worklet (docs/94), with the WebCodecs path behind it.
        createPlayback: (cb) => {
          const output = () => mixerRef.current?.voiceOutput() ?? null;
          const volumeFor = (session: number) => {
            if (speakerBlocked(session)) return 0;
            const name = speakerName(session);
            if (name === null) return 1;
            return mutedRef.current.has(name) ? 0 : loadSpeakerVolume(name);
          };
          return new VoicePlayout(
            realPlayoutDeps(output, (fcb) => new VoicePlayback(realPlaybackDeps(output), fcb, volumeFor)),
            cb,
            volumeFor,
          );
        },
        setVoiceMuted: (muted) => mixerRef.current?.setVoiceMuted(muted),
        now: () => performance.now(),
        onChange: (st) => useVoiceStore.getState().set(st),
        saveSpeechLevel,
      },
      store.talkMode,
      {
        noiseMode: store.noiseMode,
        speechThreshold: store.speechThreshold,
        levelThresholdDb: store.levelThresholdDb,
        speechLevelDb: loadSpeechLevel(),
      },
    );
    ctrlRef.current = ctrl;
    // R100: a block (or an unblock, or a roster that now names a blocked
    // person) changes the gain of the speakers it covers, now.
    let blockedNow = new Set<number>();
    const applyBlocks = () => {
      const next = new Set<number>();
      for (const e of useRoomStore.getState().voiceRoster ?? []) if (speakerBlocked(e.session)) next.add(e.session);
      for (const session of next) if (!blockedNow.has(session)) ctrl.setSpeakerVolume(session, 0);
      for (const session of blockedNow) {
        if (next.has(session)) continue;
        const name = speakerName(session);
        if (name !== null) ctrl.setSpeakerVolume(session, mutedRef.current.has(name) ? 0 : loadSpeakerVolume(name));
      }
      blockedNow = next;
    };
    const offBlocks = useBlockStore.subscribe(applyBlocks);
    // The snapshot and the owners too: a person matches by the nickname they
    // show now, or by a stream or camera they own.
    const offRoster = useRoomStore.subscribe((st, prev) => {
      const changed =
        st.voiceRoster !== prev.voiceRoster ||
        st.snapshot !== prev.snapshot ||
        st.streamOwners !== prev.streamOwners ||
        st.cameraRoster !== prev.cameraRoster;
      if (changed) applyBlocks();
    });
    return () => {
      offBlocks();
      offRoster();
      if (ctrlRef.current === ctrl) ctrlRef.current = null;
      ctrl.dispose();
      useVoiceStore.getState().reset();
    };
    // Mount only: the refs carry everything that changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Push-to-talk on the keyboard, while the tab has focus. A listener, not an
  // action: it acts only on the key's own events.
  const phase = useVoiceStore((s) => s.phase);
  const talkMode = useVoiceStore((s) => s.talkMode);
  const pttKey = useVoiceStore((s) => s.pttKey);
  const listenOnly = useVoiceStore((s) => s.listenOnly);
  const pttLive = phase === 'connected' && talkMode === 'ptt' && !listenOnly;
  useEffect(() => {
    if (!pttLive) return;
    const down = (e: KeyboardEvent) => {
      if (e.code !== pttKey || isEditable(e.target) || controlKey(e.target, e.code)) return;
      e.preventDefault();
      if (!e.repeat) ctrlRef.current?.setPttHeld(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === pttKey) ctrlRef.current?.setPttHeld(false);
    };
    // A key released while the tab was in the background never reaches us.
    const release = () => ctrlRef.current?.setPttHeld(false);
    const hidden = () => {
      if (document.visibilityState === 'hidden') release();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', hidden);
      release();
    };
  }, [pttLive, pttKey]);

  const actions = useMemo<VoiceActions>(
    () => ({
      join: (listenOnly) => {
        // From the click: the shared context may be waiting for a gesture.
        void mixerRef.current?.resume();
        void ctrlRef.current?.join(listenOnly);
      },
      unmute: async () => {
        void mixerRef.current?.resume();
        return (await ctrlRef.current?.unmuteFromListening()) ?? false;
      },
      leave: () => ctrlRef.current?.leave(),
      retry: () => {
        void mixerRef.current?.resume();
        ctrlRef.current?.retry();
      },
      setMuted: (m) => ctrlRef.current?.setSelfMuted(m),
      setDeafened: (d) => ctrlRef.current?.setSelfDeafened(d),
      setTalkMode: (mode) => {
        saveTalkMode(mode);
        ctrlRef.current?.setTalkMode(mode);
      },
      setPttHeld: (held) => ctrlRef.current?.setPttHeld(held),
      setPttKey: (code) => {
        if (!validPttKey(code)) return;
        savePttKey(code);
        useVoiceStore.getState().set({ pttKey: code });
      },
      setSpeakerVolume: (session, name, volume, muted) => {
        if (muted) mutedRef.current.add(name);
        else mutedRef.current.delete(name);
        saveSpeakerVolume(name, volume);
        ctrlRef.current?.setSpeakerVolume(session, muted || speakerBlocked(session) ? 0 : volume);
      },
      isSpeakerMuted: (name) => mutedRef.current.has(name),
      setNoiseMode: (mode) => {
        saveNoiseMode(mode);
        ctrlRef.current?.setNoiseMode(mode);
      },
      setSpeechThreshold: (on) => {
        const v = clampSpeechThreshold(on);
        saveSpeechThreshold(v);
        ctrlRef.current?.setSpeechThreshold(v);
      },
      setLevelThresholdDb: (db) => {
        const v = clampLevelThresholdDb(db);
        saveLevelThresholdDb(v);
        ctrlRef.current?.setLevelThresholdDb(v);
      },
      setHearSelf: (on) => ctrlRef.current?.setHearSelf(on),
      resetAudio: () => {
        clearAudioPrefs();
        const ctrl = ctrlRef.current;
        if (!ctrl) return;
        ctrl.forgetSpeechLevel();
        if (ctrl.getState().noiseMode !== DEFAULT_NOISE_MODE) ctrl.setNoiseMode(DEFAULT_NOISE_MODE);
        ctrl.setSpeechThreshold(DEFAULT_SPEECH_THRESHOLD);
        ctrl.setLevelThresholdDb(DEFAULT_LEVEL_THRESHOLD_DB);
        ctrl.setHearSelf(false);
      },
      meter: () => ctrlRef.current?.meter() ?? null,
    }),
    [mixerRef],
  );

  const events = useMemo<RoomVoiceEvents>(
    () => ({
      onTicket: (url, ticket) => ctrlRef.current?.onTicket(url, ticket),
      onRejected: (reason, message) => ctrlRef.current?.onTicketRejected(reason, message),
    }),
    [],
  );

  // R93 (docs/97 D8): the live playout's per-speaker counters, read by the
  // call session's telemetry; never stored.
  const playoutStats = useCallback(() => ctrlRef.current?.playoutStats() ?? [], []);

  return { actions, events, playoutStats };
}
