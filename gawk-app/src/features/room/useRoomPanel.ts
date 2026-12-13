import { useCallback, useEffect, useState } from 'react';
import { useEscape } from '../../lib/useEscape';
import { useRoomStore } from '../../state/roomStore';
import { loadVoiceHintSeen, saveVoiceHintSeen } from './voice/voicePrefs';
import { inVoice, micOff, useVoiceStore } from './voice/voiceStore';

// Where this participant stands in the room's voice, as the room's chrome
// reads it.
export function useRoomVoiceStatus(hasVoice: boolean) {
  const voicePhase = useVoiceStore((s) => s.phase);
  // Listening in voice with nothing to explain it but the bar's Unmute.
  const voiceListening = useVoiceStore((s) => inVoice(s.phase) && s.listenOnly && s.micFailure === null);
  const voicePrivate = useRoomStore((s) => s.voicePrivate);
  const voiceRosterLen = useRoomStore((s) => s.voiceRoster?.length ?? null);
  const voiceAvailable = useRoomStore((s) => s.voiceAvailable);
  // The microphone is open in voice: it has settings to show.
  const micSettingsOffered = useVoiceStore((s) => inVoice(s.phase) && !s.listenOnly) && hasVoice;
  // Your own circle's microphone mark (docs/95 D9): off while muted,
  // listening, or not connected. A room with no voice has no mark.
  const micLive = useVoiceStore((s) => s.phase === 'connected' && !s.listenOnly && !micOff(s));
  return { voicePhase, voiceListening, voicePrivate, voiceRosterLen, voiceAvailable, micSettingsOffered, micLive };
}

// The people-and-chat panel: open from the header, and it STAYS open until
// closed — it is not chrome, it is a thing the participant asked to look
// at, so it does not fade with the overlays. A bottom sheet on a phone (CSS).
// P4 (docs/82): in a room with voice the panel holds it too — the voice
// section at its top, the people in voice on their rows. The header's
// Voice button, the invite chip, the dock and the call bar open it.
// Closing it never leaves voice.
export function useRoomPanel({
  hasVoice,
  capable,
  joined,
  voicePhase,
  voiceAvailable,
  voiceRosterLen,
}: {
  hasVoice: boolean;
  capable: boolean;
  joined: boolean;
  voicePhase: string;
  voiceAvailable: boolean;
  voiceRosterLen: number | null;
}) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [hintSeen, setHintSeen] = useState(loadVoiceHintSeen);
  const openVoice = useCallback(() => {
    setPanelOpen(true);
    // Opening voice is what the hint asked for.
    saveVoiceHintSeen();
    setHintSeen(true);
  }, []);
  // Esc closes the panel opened last, as on every screen (F9).
  useEscape(panelOpen, () => setPanelOpen(false));
  // The invite chip's ×: this visit only.
  const [inviteHidden, setInviteHidden] = useState(false);
  // In a room with cameras the panel has no voice section (docs/95 D15), so
  // opening it is not "opening voice" and leaves the voice hint alone.
  const togglePanel = () => (panelOpen ? setPanelOpen(false) : hasVoice && !capable ? openVoice() : setPanelOpen(true));
  // The one-time hint: a voice room where nobody is in voice yet (with
  // someone there, the invite chip says it instead). It fades with the
  // header rather than holding the chrome over the video (review round 1).
  const showVoiceHint =
    hasVoice && joined && !hintSeen && !panelOpen && voicePhase === 'idle' && voiceAvailable && voiceRosterLen === 0;
  const dismissVoiceHint = useCallback(() => {
    saveVoiceHintSeen();
    setHintSeen(true);
  }, []);
  // End room's confirm (RoomPanel). Closing the panel drops it, so it never
  // greets a later open.
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  useEffect(() => {
    if (!panelOpen) setConfirmingEnd(false);
  }, [panelOpen]);

  return {
    panelOpen,
    setPanelOpen,
    openVoice,
    togglePanel,
    inviteHidden,
    setInviteHidden,
    showVoiceHint,
    dismissVoiceHint,
    confirmingEnd,
    setConfirmingEnd,
  };
}
