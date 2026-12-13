import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { RoomAudioMixer } from './roomAudio';
import { loadRoomMasterMuted, loadRoomMasterVolume, saveRoomMasterMuted, saveRoomMasterVolume } from './roomPrefs';
import { inVoice, useVoiceStore } from './voice/voiceStore';

// A new mixer at the remembered master level and mute.
function openMixer(): RoomAudioMixer {
  const mixer = new RoomAudioMixer();
  mixer.setMasterVolume(loadRoomMasterVolume());
  mixer.setMasterMuted(loadRoomMasterMuted());
  return mixer;
}

// The mixer: one AudioContext, one master gain, opened on
// the first tile shown (or the first voice join) and closed with the screen.
export function useRoomMixer(): RefObject<RoomAudioMixer | null> {
  const mixerRef = useRef<RoomAudioMixer | null>(null);
  mixerRef.current ??= openMixer();
  useEffect(() => {
    const mixer = mixerRef.current;
    return () => {
      mixer?.dispose();
      mixerRef.current = null;
    };
  }, []);
  return mixerRef;
}

// The room's sound: the tiles' shared output, the master volume and mute,
// and the gesture the browser wants before any of it plays.
export function useRoomSound({
  mixerRef,
  tilesShown,
  capable,
}: {
  mixerRef: RefObject<RoomAudioMixer | null>;
  tilesShown: boolean;
  capable: boolean;
}) {
  const audioOutput = useMemo(() => (tilesShown ? (mixerRef.current?.output() ?? null) : null), [tilesShown]);
  const [masterMuted, setMasterMuted] = useState(loadRoomMasterMuted);
  const [masterVolume, setMasterVolume] = useState(loadRoomMasterVolume);
  const setMaster = useCallback((v: number) => {
    setMasterVolume(v);
    mixerRef.current?.setMasterVolume(v);
    saveRoomMasterVolume(v);
  }, []);
  const muteMaster = useCallback((m: boolean) => {
    setMasterMuted(m);
    mixerRef.current?.setMasterMuted(m);
    saveRoomMasterMuted(m);
  }, []);
  const [masterOpen, setMasterOpen] = useState(false);
  // The shared context is gesture-gated once for every tile; the mixer's
  // state is not reactive, so it is sampled while tiles are shown.
  // A call's voice plays through the same context, and since R91 it is
  // joined without a click (docs/95 D6): a person who opened a link and has
  // not touched the page yet hears nothing until they do, so the same prompt
  // covers voice there.
  const callVoiceLive = useVoiceStore((s) => inVoice(s.phase)) && capable;
  const soundLive = tilesShown || callVoiceLive;
  const [needsGesture, setNeedsGesture] = useState(false);
  useEffect(() => {
    if (!soundLive) {
      setNeedsGesture(false);
      return;
    }
    const tick = () => setNeedsGesture(mixerRef.current?.needsGesture ?? false);
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [soundLive]);
  // In a call the first click or key anywhere is that gesture: the prompt
  // says to tap, and a tap on anything else (Unmute, a face) must not leave
  // the call silent.
  const gestureForVoice = needsGesture && callVoiceLive;
  useEffect(() => {
    if (!gestureForVoice) return;
    const resume = () => {
      void mixerRef.current?.resume().then(() => setNeedsGesture(mixerRef.current?.needsGesture ?? false));
    };
    window.addEventListener('click', resume, true);
    window.addEventListener('keydown', resume, true);
    return () => {
      window.removeEventListener('click', resume, true);
      window.removeEventListener('keydown', resume, true);
    };
  }, [gestureForVoice]);
  // The "Tap for sound" prompt's own click.
  const resumeSound = () => {
    void mixerRef.current?.resume().then(() => setNeedsGesture(mixerRef.current?.needsGesture ?? false));
  };

  return {
    audioOutput,
    masterMuted,
    masterVolume,
    setMaster,
    muteMaster,
    masterOpen,
    setMasterOpen,
    needsGesture,
    soundLive,
    resumeSound,
  };
}
