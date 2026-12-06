import { describe, expect, it } from 'vitest';
import {
  VOICE_NOTICE,
  failureText,
  noiseCostText,
  noiseStatusText,
  serverStateNote,
  unavailableText,
} from './voiceCopy';
import type { NoiseStatus } from './voiceCapture';

describe('voice copy', () => {
  it('says the channel is Mumble’s and shared, and does not talk about recording (docs/80 §6, docs/82 OD5)', () => {
    expect(VOICE_NOTICE).toMatch(/Mumble channel shared with people outside gawk/);
    expect(VOICE_NOTICE).not.toMatch(/record/i);
  });

  it('words each failure phase apart', () => {
    expect(failureText({ error: null })).toBe('Lost the voice connection.');
    expect(failureText({ error: { phase: 'capture', message: 'x' } })).toMatch(/^Couldn’t use the microphone/);
    expect(failureText({ error: { phase: 'ticket', message: 'x' } })).toMatch(/^Couldn’t join voice/);
    expect(failureText({ error: { phase: 'connect', message: 'x' } })).toMatch(/^Couldn’t reach the voice server/);
  });

  it('says why voice is unavailable when it knows, and what the server took away', () => {
    expect(unavailableText('full')).toBe('Voice is unavailable: full');
    expect(unavailableText(null)).toBe('Voice is unavailable right now.');
    const none = { serverMuted: false, serverDeafened: false, suppressed: false };
    expect(serverStateNote(none)).toBeNull();
    expect(serverStateNote({ ...none, suppressed: true })).toMatch(/can’t speak/);
    expect(serverStateNote({ ...none, serverMuted: true })).toMatch(/muted you/);
    expect(serverStateNote({ ...none, serverMuted: true, serverDeafened: true })).toMatch(/deafened you/);
  });
});

describe('Audio section copy (docs/81 D13, D15)', () => {
  const base: NoiseStatus = {
    requested: 'rnnoise',
    running: 'rnnoise',
    loading: false,
    fallback: null,
    pending: false,
    offAvailable: true,
  };

  it('owns RNNoise’s 20 ms, and what Browser and Off cost', () => {
    expect(noiseCostText('rnnoise')).toMatch(/adds 20 ms/);
    expect(noiseCostText('browser')).toMatch(/no added delay/);
    // Off still gates on level: it does not send everything.
    expect(noiseCostText('off')).toBe('No noise suppression: the level threshold decides what is sent.');
  });

  it('says nothing when all is well, loading while it loads, and why it fell back and to what', () => {
    expect(noiseStatusText(null)).toBeNull();
    expect(noiseStatusText(base)).toBeNull();
    expect(noiseStatusText({ ...base, loading: true })).toBe('RNNoise is loading…');
    expect(noiseStatusText({ ...base, running: 'off', fallback: 'it is too slow on this device (52 % of real time)' })).toBe(
      'RNNoise isn’t available here: it is too slow on this device (52 % of real time). Using Off.',
    );
  });

  it('says nothing of a fallback while Browser or Off is the choice', () => {
    expect(noiseStatusText({ ...base, requested: 'off', running: 'off', fallback: 'it is too slow on this device (52 % of real time)' })).toBeNull();
  });

  it('says when a choice waits for the next join', () => {
    expect(noiseStatusText({ ...base, requested: 'browser', pending: true })).toBe(
      'Browser applies when you next join; RNNoise for now.',
    );
    expect(
      noiseStatusText({ ...base, running: 'browser', fallback: 'the download failed', pending: true }),
    ).toMatch(/^RNNoise isn’t available here: the download failed\. Using Browser\. RNNoise applies when you next join/);
  });
});

// R89 (docs/93 D17).
describe('the call bar’s voice word', () => {
  it('one Join voice button stands for the microphone and deafen', async () => {
    const { JOIN_VOICE_LABEL } = await import('./voiceCopy');
    expect(JOIN_VOICE_LABEL).toBe('Join voice');
  });
});

// R91 (docs/95 §5.7): the call's voice words.
describe('call voice copy', () => {
  it('pins the new words', async () => {
    const { UNMUTE_LABEL, LISTENING_LINE, VOICE_PRIVATE_NOTICE } = await import('./voiceCopy');
    expect(UNMUTE_LABEL).toBe('Unmute');
    expect(LISTENING_LINE).toBe('You’re listening. The others can’t hear you until you unmute.');
    expect(VOICE_PRIVATE_NOTICE).toBe('Only people in this call can hear you.');
  });

  // CL11 (docs/95 OD15): what others see of someone who is listening.
  it('pins the listening mark', async () => {
    const { LISTENING_MARK, LISTENING_ROW } = await import('./voiceCopy');
    expect(LISTENING_MARK).toBe('Listening');
    expect(LISTENING_ROW).toBe('listening');
  });

  it('claims privacy only when told so, and gives the Mumble notice otherwise (D14)', async () => {
    const { callVoiceNotice, VOICE_PRIVATE_NOTICE } = await import('./voiceCopy');
    expect(callVoiceNotice(true)).toBe(VOICE_PRIVATE_NOTICE);
    expect(callVoiceNotice(false)).toBe(VOICE_NOTICE);
  });

  // docs/95 D15: the call's Microphone popover holds the audio settings'
  // way back, under the words the voice panel's Audio section uses.
  it('Reset to defaults keeps its words', async () => {
    const { RESET_AUDIO_LABEL } = await import('./voiceCopy');
    expect(RESET_AUDIO_LABEL).toBe('Reset to defaults');
  });
});
