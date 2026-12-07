// @vitest-environment jsdom
//
// The call session's telemetry (R93 CT4, docs/97 D4, D8, §5.3): it begins on
// the room session's hello behind the gate, samples voice as changes summed
// over speakers, the voice state and the stage, records voice and camera
// events, and finishes when the room ends or the view goes.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { TelemetryBatch } from '../../lib/telemetry';
import { useRoomStore } from '../../state/roomStore';
import { ROOM_CAP_CAMERA, ROOM_STATE_FLAG_DYNAMIC, type RoomState } from '../../transport/wire';
import { useCameraStore } from './camera/cameraStore';
import { noteFace, resetFaceCensusForTests } from './camera/faceCensus';
import { callChainId, resetCallChainForTests } from './telemetryConsent';
import { CALL_SAMPLE_TICK_MS, useCallTelemetry, voiceDelta, type CallStats } from './useCallTelemetry';
import type { PlayoutSpeakerStats } from './voice/voicePlayout';
import { useVoiceStore } from './voice/voiceStore';

const ROOM_KEY = '010203040506';
const HELLO = {
  enabled: true,
  reportIntervalMs: 2000,
  token: '00012345000102030405060708090a0ba1a2a3a4a5a6a7a8',
  broadcastKey: ROOM_KEY,
};

function speaker(key: number, over: Partial<PlayoutSpeakerStats> = {}): PlayoutSpeakerStats {
  return {
    key,
    bufferedMs: 0,
    targetMs: 0,
    lateMs: 0,
    peakMs: 0,
    decodedMs: 0,
    lostMs: 0,
    expandMs: 0,
    stallMs: 0,
    accelMs: 0,
    latePackets: 0,
    overflowPackets: 0,
    transmissions: 0,
    ...over,
  };
}

function callRoom(): RoomState {
  return {
    flags: ROOM_STATE_FLAG_DYNAMIC,
    caps: ROOM_CAP_CAMERA,
    seq: 1,
    yourId: 1,
    code: 'AB2CD3',
    displayName: '',
    creatorToken: new Uint8Array(0),
    key: new Uint8Array([1, 2, 3, 4, 5, 6]),
    attachments: [],
    participants: [],
  };
}

const posted: string[] = [];
let clock = 0;
let speakers: PlayoutSpeakerStats[] = [];
let streams = 0;

function mount() {
  return renderHook(() => useCallTelemetry({ playoutStats: () => speakers, streamsShown: () => streams }));
}

const batches = () => posted.map((b) => JSON.parse(b) as TelemetryBatch<CallStats>);
const advance = (ms: number) => {
  clock += ms;
  vi.advanceTimersByTime(ms);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  posted.length = 0;
  clock = 0;
  speakers = [];
  streams = 0;
  localStorage.clear();
  resetCallChainForTests();
  resetFaceCensusForTests();
  useRoomStore.getState().reset();
  useRoomStore.getState().replaceState(callRoom());
  useVoiceStore.getState().reset();
  useCameraStore.getState().reset();
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    posted.push(String((init as RequestInit | undefined)?.body ?? ''));
    return new Response(null, { status: 204 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('voiceDelta (§5.3)', () => {
  it('sums the change since the last kept sample over speakers, and the maxima now', () => {
    const base = voiceDelta([speaker(1, { decodedMs: 1000, lostMs: 10, latePackets: 1 })], new Map()).next;
    const d = voiceDelta(
      [
        speaker(1, { decodedMs: 2980, lostMs: 18, expandMs: 4, stallMs: 0, latePackets: 2, bufferedMs: 64, targetMs: 60 }),
        speaker(2, { decodedMs: 500, stallMs: 20, bufferedMs: 40, targetMs: 80 }),
      ],
      base,
    );
    expect(d).toMatchObject({
      speakers: 2,
      heardMs: 2480,
      concealedMs: 12,
      stallMs: 20,
      latePackets: 1,
      bufferedMsMax: 64,
      targetMsMax: 80,
    });
  });

  it('a speaker built again counts from zero, never negative', () => {
    const base = voiceDelta([speaker(1, { decodedMs: 5000, latePackets: 9 })], new Map()).next;
    const d = voiceDelta([speaker(1, { decodedMs: 300, latePackets: 1 })], base);
    expect(d.heardMs).toBe(300);
    expect(d.latePackets).toBe(1);
  });
});

describe('useCallTelemetry (D8)', () => {
  it('behind a closed gate begins nothing and sends nothing', () => {
    localStorage.setItem('gawk:call-diagnostics', 'off');
    const { result, unmount } = mount();
    act(() => result.current.events.onHello(HELLO, 'https://telemetry.example/v1/ingest'));
    advance(10_000);
    act(() => useVoiceStore.getState().set({ phase: 'connected' }));
    unmount();
    expect(posted).toEqual([]);
  });

  it('begins on the hello and reports the call: voice deltas, state, stage and events', async () => {
    localStorage.setItem('gawk:call-diagnostics', 'on');
    speakers = [speaker(1, { decodedMs: 1000, lostMs: 10, latePackets: 1 })];
    const { result, unmount } = mount();
    act(() => result.current.events.onHello(HELLO, ''));

    // Voice: joined listening, then the microphone on.
    act(() => useVoiceStore.getState().set({ phase: 'connected', listenOnly: true }));
    act(() => useVoiceStore.getState().set({ listenOnly: false }));
    act(() => useCameraStore.getState().set({ state: 'on' }));
    noteFace({}, 'live');
    noteFace({}, 'connecting');
    streams = 1;
    speakers = [
      speaker(1, { decodedMs: 2980, lostMs: 18, expandMs: 4, latePackets: 2, bufferedMs: 64, targetMs: 60 }),
      speaker(2, { decodedMs: 500 }),
    ];
    // Ticks inside the report interval are not kept, and lose nothing.
    advance(CALL_SAMPLE_TICK_MS);
    advance(2000 - CALL_SAMPLE_TICK_MS);

    act(() => useRoomStore.getState().setEnded(null));
    await act(async () => {});
    unmount();

    const [b] = batches();
    expect(b).toMatchObject({ role: 'participant', media: 'call', roomKey: ROOM_KEY, broadcastKey: ROOM_KEY, final: true });
    expect(b.app.surface).toBe('participant');
    expect(b.chainId).toBe(callChainId(ROOM_KEY));
    expect(b.samples).toHaveLength(2);
    // The first sample counts from the hello: nothing heard yet.
    expect(b.samples[0].stats).toMatchObject({ heardMs: 0, voice: 'off', speakers: 1 });
    expect(b.samples[1].stats).toMatchObject({
      voice: 'mic',
      deafened: false,
      speakers: 2,
      heardMs: 2480,
      concealedMs: 12,
      stallMs: 0,
      latePackets: 1,
      bufferedMsMax: 64,
      targetMsMax: 60,
      facesShown: 2,
      facesLive: 1,
      cameraOn: true,
      streamsShown: 1,
      documentHidden: false,
    });
    expect(b.events.map((e) => e.kind)).toEqual(['voice-join', 'mic-on', 'camera-on', 'room-ended']);
    expect(posted).toHaveLength(1);
  });

  it('records the way out of voice, and finishes when the view goes', () => {
    localStorage.setItem('gawk:call-diagnostics', 'on');
    act(() => useVoiceStore.getState().set({ phase: 'connected' }));
    const { result, unmount } = mount();
    act(() => result.current.events.onHello(HELLO, ''));
    act(() => useVoiceStore.getState().set({ selfMuted: true }));
    act(() => useCameraStore.getState().set({ state: 'on' }));
    act(() => useCameraStore.getState().set({ state: 'off' }));
    act(() => useVoiceStore.getState().set({ phase: 'idle' }));
    unmount();
    const [b] = batches();
    expect(b.final).toBe(true);
    expect(b.events.map((e) => e.kind)).toEqual(['mic-off', 'camera-on', 'camera-off', 'voice-leave']);
  });

  it('a rejoin is a new session of the same chain', () => {
    localStorage.setItem('gawk:call-diagnostics', 'on');
    const { result, unmount } = mount();
    act(() => result.current.events.onHello(HELLO, ''));
    act(() => result.current.events.onHello({ ...HELLO, token: '00012345ffeeddccbbaa99887766554433221100a1a2a3a4' }, ''));
    unmount();
    const all = batches();
    expect(new Set(all.map((b) => b.token)).size).toBe(2);
    expect(new Set(all.map((b) => b.chainId)).size).toBe(1);
  });
});
