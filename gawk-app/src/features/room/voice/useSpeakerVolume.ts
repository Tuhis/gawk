import { useState } from 'react';
import { loadSpeakerVolume } from './voicePrefs';
import type { VoiceActions } from './useRoomVoice';
import type { VoiceRosterRow } from './voiceRoster';

export interface SpeakerVolume {
  volume: number;
  muted: boolean;
  // The volume as shown, in percent.
  pct: number;
  setVolume: (v: number) => void;
  setMuted: (m: boolean) => void;
}

// One person's volume for you. Held by the row or menu that shows it, not by
// the slider (SpeakerVolumeControl): a closed row still shows the percentage.
// `row` is null for a person who is not in voice.
export function useSpeakerVolume(row: VoiceRosterRow | null, actions: VoiceActions): SpeakerVolume {
  const [volume, setVolume] = useState(() => (row ? loadSpeakerVolume(row.mumbleName) : 1));
  // From the visit's mute set, not false: a person who reconnects to Mumble
  // gets a new session and so a new row, and must still show as muted.
  const [muted, setMuted] = useState(() => (row ? actions.isSpeakerMuted(row.mumbleName) : false));
  const apply = (v: number, m: boolean) => {
    if (row) actions.setSpeakerVolume(row.session, row.mumbleName, v, m);
  };
  return {
    volume,
    muted,
    pct: Math.round(volume * 100),
    setVolume: (v) => {
      setVolume(v);
      apply(v, muted);
    },
    setMuted: (m) => {
      setMuted(m);
      apply(volume, m);
    },
  };
}
