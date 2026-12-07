// The call session's telemetry (R93, docs/97 D8, §5.3): one session per room
// connection, role `participant`, keyed by the room key, `media: "call"`.
// It carries what no media session can: the voice heard (from the playout's
// per-speaker counters, summed over speakers), the voice state, and how many
// faces and streams are on screen.
//
// Its identity is the room session's own hello (RoomEventTelemetryHello, once
// per join in a room with cameras when the fleet collects). The token goes
// straight from the room session to the collector: never into a store, never
// into Copy diagnostics. A closed gate (the box was not ticked) never begins
// the collector, so it makes no request at all (D4).

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useTelemetryCollector } from '../../lib/useTelemetry';
import { readVisibility, type VisibilitySample } from '../../lib/visibility';
import { useRoomStore } from '../../state/roomStore';
import type { TelemetryHelloMessage } from '../../transport/wire';
import { useCameraStore } from './camera/cameraStore';
import { faceCounts } from './camera/faceCensus';
import { adoptAdvertisedUrl, callChainId, callTelemetryAllowed } from './telemetryConsent';
import type { RoomTelemetryEvents } from './useRoomSession';
import type { PlayoutSpeakerStats } from './voice/voicePlayout';
import { micOff, useVoiceStore } from './voice/voiceStore';

export type CallVoiceState = 'off' | 'listening' | 'mic';

// One sample (§5.3). The four voice counters are the change since the
// previous sample, summed over speakers; the two maxima are now.
export interface CallStats extends VisibilitySample {
  voice: CallVoiceState;
  deafened: boolean;
  speakers: number;
  heardMs: number;
  concealedMs: number;
  stallMs: number;
  latePackets: number;
  bufferedMsMax: number;
  targetMsMax: number;
  facesShown: number;
  facesLive: number;
  cameraOn: boolean;
  streamsShown: number;
}

// How often a sample is built: the playout's own report clock (docs/94 D12).
// The collector keeps one per report interval, and the voice counters'
// baseline moves only when it does, so the ticks in between lose nothing.
export const CALL_SAMPLE_TICK_MS = 500;

interface SpeakerBase {
  heard: number;
  concealed: number;
  stall: number;
  late: number;
}

function speakerBase(s: PlayoutSpeakerStats): SpeakerBase {
  return { heard: s.decodedMs, concealed: s.lostMs + s.expandMs, stall: s.stallMs, late: s.latePackets };
}

// The voice part of a sample against the last kept one. A speaker the
// worklet released and built again starts its counters over: one that went
// backwards is counted from zero.
export function voiceDelta(
  speakers: readonly PlayoutSpeakerStats[],
  base: ReadonlyMap<number, SpeakerBase>,
): Pick<CallStats, 'speakers' | 'heardMs' | 'concealedMs' | 'stallMs' | 'latePackets' | 'bufferedMsMax' | 'targetMsMax'> & {
  next: Map<number, SpeakerBase>;
} {
  const next = new Map<number, SpeakerBase>();
  let heard = 0;
  let concealed = 0;
  let stall = 0;
  let late = 0;
  let bufferedMax = 0;
  let targetMax = 0;
  for (const s of speakers) {
    const cur = speakerBase(s);
    next.set(s.key, cur);
    let prev = base.get(s.key);
    if (prev === undefined || cur.heard < prev.heard || cur.late < prev.late) prev = { heard: 0, concealed: 0, stall: 0, late: 0 };
    heard += Math.max(0, cur.heard - prev.heard);
    concealed += Math.max(0, cur.concealed - prev.concealed);
    stall += Math.max(0, cur.stall - prev.stall);
    late += Math.max(0, cur.late - prev.late);
    bufferedMax = Math.max(bufferedMax, s.bufferedMs);
    targetMax = Math.max(targetMax, s.targetMs);
  }
  return {
    speakers: speakers.length,
    heardMs: Math.round(heard),
    concealedMs: Math.round(concealed),
    stallMs: Math.round(stall),
    latePackets: late,
    bufferedMsMax: Math.round(bufferedMax),
    targetMsMax: Math.round(targetMax),
    next,
  };
}

// Off: not in voice. Listening: in voice with no microphone sending, whoever
// turned it off. Mic: the microphone is on.
export function callVoiceState(): CallVoiceState {
  const v = useVoiceStore.getState();
  if (v.phase !== 'connected') return 'off';
  return v.listenOnly || micOff(v) ? 'listening' : 'mic';
}

export interface CallTelemetrySources {
  // The live playout's counters (useRoomVoice's playoutStats).
  playoutStats: () => PlayoutSpeakerStats[];
  // How many streams the room view shows now.
  streamsShown: () => number;
}

// Mounted once by the room view. `events` goes to useRoomSession.
export function useCallTelemetry(sources: CallTelemetrySources): { events: RoomTelemetryEvents } {
  const collector = useTelemetryCollector<CallStats>('participant', { media: 'call' });
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const baseRef = useRef<Map<number, SpeakerBase>>(new Map());
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopTicking = useCallback(() => {
    if (tickRef.current !== null) clearInterval(tickRef.current);
    tickRef.current = null;
  }, []);

  const tick = useCallback(() => {
    if (!collector.active) {
      stopTicking();
      return;
    }
    const src = sourcesRef.current;
    const voice = useVoiceStore.getState();
    const { next, ...heard } = voiceDelta(src.playoutStats(), baseRef.current);
    const faces = faceCounts();
    const stats: CallStats = {
      voice: callVoiceState(),
      deafened: voice.selfDeafened || voice.serverDeafened,
      ...heard,
      facesShown: faces.shown,
      facesLive: faces.live,
      cameraOn: useCameraStore.getState().state === 'on',
      streamsShown: src.streamsShown(),
      ...readVisibility(),
    };
    if (collector.sample(stats)) baseRef.current = next;
  }, [collector, stopTicking]);

  // What the samples cannot show: voice and camera turned on and off, and the
  // room ending. event() records nothing while no session is begun.
  useEffect(() => {
    let voice = callVoiceState();
    let cameraOn = useCameraStore.getState().state === 'on';
    const offVoice = useVoiceStore.subscribe(() => {
      const now = callVoiceState();
      if (now === voice) return;
      if (voice === 'off') collector.event('voice-join');
      if (now === 'mic') collector.event('mic-on');
      if (voice === 'mic') collector.event('mic-off');
      if (now === 'off') collector.event('voice-leave');
      voice = now;
    });
    const offCamera = useCameraStore.subscribe((s) => {
      const on = s.state === 'on';
      if (on === cameraOn) return;
      cameraOn = on;
      collector.event(on ? 'camera-on' : 'camera-off');
    });
    const offRoom = useRoomStore.subscribe((s, prev) => {
      if (s.status === 'ended' && prev.status !== 'ended' && collector.active) {
        collector.event('room-ended');
        collector.finish();
      }
    });
    return () => {
      offVoice();
      offCamera();
      offRoom();
      stopTicking();
    };
  }, [collector, stopTicking]);

  const events = useMemo<RoomTelemetryEvents>(
    () => ({
      onHello: (hello: TelemetryHelloMessage, url: string) => {
        // docs/97 D4: the gate is read here, at begin(). Closed, nothing
        // begins and nothing is ever sent.
        if (!callTelemetryAllowed()) return;
        const roomKey = hello.broadcastKey;
        collector.setRoomKey(roomKey);
        collector.setChainId(callChainId(roomKey));
        adoptAdvertisedUrl(collector, url);
        collector.begin(hello);
        if (!collector.active) return;
        // The counters so far belong to no session of this one: a rejoin's
        // first sample counts from now.
        baseRef.current = voiceDelta(sourcesRef.current.playoutStats(), new Map()).next;
        stopTicking();
        tickRef.current = setInterval(tick, CALL_SAMPLE_TICK_MS);
        tick();
      },
    }),
    [collector, tick, stopTicking],
  );

  return { events };
}
