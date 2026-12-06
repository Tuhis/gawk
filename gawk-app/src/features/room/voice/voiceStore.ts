// The voice client's view state (voiceController.ts publishes into it) and
// the push-to-talk key, for the room screen to render from. Not persisted;
// the preferences live in voicePrefs.ts.

import { create } from 'zustand';
import { INITIAL_VOICE_STATE, type VoiceViewState } from './voiceController';
import { loadLevelThresholdDb, loadNoiseMode, loadPttKey, loadSpeechThreshold, loadTalkMode } from './voicePrefs';

// In a call, or on the way into one: the dock and the in-call panel show.
export function inVoice(phase: VoiceViewState['phase']): boolean {
  return phase === 'connected' || phase === 'joining' || phase === 'rejoining';
}

export interface VoiceStoreState extends VoiceViewState {
  pttKey: string;
  set: (patch: Partial<VoiceStoreState>) => void;
  reset: () => void;
}

// The microphone is off whoever turned it off: the person (mute, deafen) or
// the server. One rule for the microphone toggle and for the mark on your
// own circle in a call.
export function micOff(s: Pick<VoiceViewState, 'selfMuted' | 'selfDeafened' | 'serverMuted' | 'suppressed' | 'serverDeafened'>): boolean {
  return s.selfMuted || s.selfDeafened || s.serverMuted || s.suppressed || s.serverDeafened;
}

function stored(): Partial<VoiceStoreState> {
  return {
    talkMode: loadTalkMode(),
    pttKey: loadPttKey(),
    noiseMode: loadNoiseMode(),
    speechThreshold: loadSpeechThreshold(),
    levelThresholdDb: loadLevelThresholdDb(),
  };
}

export const useVoiceStore = create<VoiceStoreState>((set) => ({
  ...INITIAL_VOICE_STATE,
  pttKey: '',
  ...stored(),
  set: (patch) => set(patch),
  reset: () => set({ ...INITIAL_VOICE_STATE, ...stored() }),
}));
