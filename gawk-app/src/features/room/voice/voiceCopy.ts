// The voice panel's words (R79), kept apart from the components so they are
// unit-tested on their own.

import { LOST_MESSAGE } from './voiceController';
import type { VoiceViewState } from './voiceController';
import type { NoiseStatus } from './voiceCapture';
import { RNNOISE_DELAY_MS } from './voiceFraming';
import type { NoiseMode } from './voicePrefs';

// docs/80 §6: the channel is Mumble's and shared. Recording is not
// mentioned: it only confused people (docs/82 OD5).
export const VOICE_NOTICE = 'This is a Mumble channel shared with people outside gawk; anyone in it can hear you.';
export const VOICE_ROOM_UNAVAILABLE = 'Voice is unavailable right now.';

// ---- R81's room voice UI (docs/82) -----------------------------------------

// The one-time hint under the header's Voice button, while nobody is in voice.
export const VOICE_HINT = 'This room has voice chat. Talk with the room, or listen only.';

export function inVoiceText(n: number): string {
  return `${n} in voice`;
}

// The first join's card: what each talk mode does, in one line.
export const FIRST_JOIN_TITLE = 'How do you want to talk?';
export const VAD_EXPLAIN = 'Sends while you speak. Say something: the light turns green when you are sent.';

// Push to talk sends exactly while the key is held (talkGate.ts): the
// threshold does nothing then, so it is not shown.
export const PTT_NO_THRESHOLD = 'Push to talk sends while you hold the key, so there is no threshold to set.';

// Under the threshold: which way to move it. The speech threshold rides on
// the learned voice level (docs/82), the level gate's does not.
export const THRESHOLD_HELP = 'Noise getting through: raise it. Words cut off: lower it.';
export const SPEECH_THRESHOLD_HELP = `Learns your voice level as you talk. ${THRESHOLD_HELP}`;

export function unavailableText(reason: string | null): string {
  return reason ? `Voice is unavailable: ${reason}` : VOICE_ROOM_UNAVAILABLE;
}

export function failureText(s: Pick<VoiceViewState, 'error'>): string {
  const e = s.error;
  if (!e) return LOST_MESSAGE;
  switch (e.phase) {
    case 'capture':
      return `Couldn’t use the microphone. ${e.message}`;
    case 'ticket':
      return `Couldn’t join voice. ${e.message}`;
    default:
      return `Couldn’t reach the voice server. ${e.message}`;
  }
}

// Why the microphone (or playback) is out of the user's hands, from VoiceState.
export function serverStateNote(s: Pick<VoiceViewState, 'serverMuted' | 'serverDeafened' | 'suppressed'>): string | null {
  if (s.serverDeafened) return 'A Mumble admin deafened you.';
  if (s.serverMuted) return 'A Mumble admin muted you.';
  if (s.suppressed) return 'You can’t speak in this Mumble channel.';
  return null;
}


// ---- The Audio section (R80, docs/81 D13, D15) ----------------------------

export const NOISE_MODE_LABEL: Record<NoiseMode, string> = {
  rnnoise: 'RNNoise',
  browser: 'Browser',
  off: 'Off',
};

// What the chosen mode costs, in one line (D15; D8 owns the 20 ms).
export function noiseCostText(mode: NoiseMode): string {
  switch (mode) {
    case 'rnnoise':
      return `RNNoise adds ${RNNOISE_DELAY_MS} ms and opens on speech, not on loudness.`;
    case 'browser':
      return 'The browser’s own noise suppression: no added delay.';
    default:
      return 'No noise suppression: the level threshold decides what is sent.';
  }
}

// The status line under the selector, or null when there is nothing to say.
export function noiseStatusText(n: NoiseStatus | null): string | null {
  if (!n) return null;
  const parts: string[] = [];
  // A fallback matters only while RNNoise is the choice: a late watchdog or
  // download failure after a switch away from it is nobody's business.
  if (n.fallback !== null && n.requested === 'rnnoise') {
    parts.push(`RNNoise isn’t available here: ${n.fallback}. Using ${NOISE_MODE_LABEL[n.running]}.`);
  } else if (n.loading) {
    parts.push('RNNoise is loading…');
  }
  if (n.pending) {
    parts.push(`${NOISE_MODE_LABEL[n.requested]} applies when you next join; ${NOISE_MODE_LABEL[n.running]} for now.`);
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

// R89 (docs/93 D17): not in voice, the call bar's microphone and deafen
// buttons are this one button.
export const JOIN_VOICE_LABEL = 'Join voice';

// ---- R91 calls (docs/95 D7, D14, §5.4, §5.7) -------------------------------

// The call bar's green button while this browser only listens.
export const UNMUTE_LABEL = 'Unmute';
// Above the call bar until Unmute has worked once on this device.
export const LISTENING_LINE = 'You’re listening. The others can’t hear you until you unmute.';
// What the others see of someone who joined voice and has not turned a
// microphone on (docs/95 OD15): on their tile or circle, and under their
// name in the People panel.
export const LISTENING_MARK = 'Listening';
export const LISTENING_ROW = 'listening';
// Shown only after the bridge read the channel's lock back (docs/95 OD12).
export const VOICE_PRIVATE_NOTICE = 'Only people in this call can hear you.';

// Who can hear a call's voice: the private line once the relay said so, the
// Mumble notice until then and whenever the check failed.
export function callVoiceNotice(isPrivate: boolean): string {
  return isPrivate ? VOICE_PRIVATE_NOTICE : VOICE_NOTICE;
}

// The audio settings' way back: in the voice panel's Audio section, and in a
// call's Microphone popover (docs/95 D15: that room's panel has no Voice
// section, so the popover holds what only the section had).
export const RESET_AUDIO_LABEL = 'Reset to defaults';
