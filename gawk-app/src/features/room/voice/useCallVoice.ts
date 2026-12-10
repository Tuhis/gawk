// Voice in a call (R91, docs/95 OD4, D6, D7, §5.4). A call is a room with
// cameras (D1); where it also has voice, joining the room joins voice:
//
//   - listening, without a prompt (listen-only never opens the microphone),
//     once per room join: decided when the room session's first state says
//     the room has cameras and voice, and done as soon as the relay says
//     voice can be joined (at once, in a call that is already running);
//   - or with the microphone at once, when it was left on in the last call
//     (gawk:call-mic) AND the browser already allows it, so no prompt can
//     appear either;
//   - or with the microphone at once because the lobby had it on (R98,
//     docs/101 D3): the lobby opened it in this page a moment ago, so
//     opening it again cannot prompt, even where the Permissions API cannot
//     say so (Firefox); the lobby's off is listening, whatever was left;
//   - Unmute restarts the voice session with the microphone (the
//     controller's unmuteFromListening); a refusal leaves it listening.
//
// The join is fired by the room store's own change, the arrival of that
// state, never by a render (CODE-REVIEW's effect rule), and the voice
// actions are read through a ref. A room without cameras never reaches any
// of it: its voice is joined from its own controls, as before.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { roomHasCameras, roomHasVoice, useRoomStore } from '../../../state/roomStore';
import type { VoiceActions } from './useRoomVoice';
import { voiceCaptureSupported } from './voiceCapture';
import { VOICE_NOTICE } from './voiceCopy';
import { loadCallMic, loadCallUnmutedOnce, saveCallMic, saveCallUnmutedOnce, saveTalkModeChosen } from './voicePrefs';
import { inVoice, useVoiceStore } from './voiceStore';
import { takeLobbyMic } from '../lobby/lobbyIntent';

// How long after Mumble has this session the relay's word on the channel
// (the VoicePrivacy event) is waited for before saying it is shared.
export const PRIVACY_SETTLE_MS = 2000;

// Whether the browser already allows the microphone, so opening it cannot
// prompt. False for `prompt` and `denied`, and wherever the question cannot
// be asked: no Permissions API, or one that does not know the name (Firefox
// rejects 'microphone').
export async function microphoneGranted(): Promise<boolean> {
  try {
    const permissions = typeof navigator === 'undefined' ? undefined : navigator.permissions;
    if (!permissions || typeof permissions.query !== 'function') return false;
    const status = await permissions.query({ name: 'microphone' as PermissionName });
    return status.state === 'granted';
  } catch {
    return false;
  }
}

function inCall(): boolean {
  return roomHasCameras(useRoomStore.getState().snapshot);
}

export interface CallVoice {
  // The room's voice actions. In a room with cameras, Mute and Unmute also
  // remember how the microphone was left (gawk:call-mic).
  actions: VoiceActions;
  // The call bar's Unmute, or null where this browser cannot capture.
  unmute: (() => void) | null;
  // The call bar's Join voice: listening, directly (D6).
  joinListening: () => void;
  // Unmute has worked on this device before: the listening line is done.
  unmutedOnce: boolean;
}

export function useCallVoice({
  actions,
  onNotice,
}: {
  actions: VoiceActions;
  // A line the person must be told once (the shared channel's notice after
  // a join that went straight to the microphone).
  onNotice: (text: string) => void;
}): CallVoice {
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;
  const [unmutedOnce, setUnmutedOnce] = useState(loadCallUnmutedOnce);
  const [canCapture] = useState(voiceCaptureSupported);

  // The microphone is open in a call: remembered for the next one, the
  // listening line has done its job, and the talk-mode question is answered
  // (Voice activity, the default; a room without cameras does not ask later).
  const talking = useCallback(() => {
    saveCallMic('on');
    saveCallUnmutedOnce();
    saveTalkModeChosen();
    setUnmutedOnce(true);
  }, []);

  const unmute = useCallback(() => {
    void actionsRef.current.unmute().then((ok) => {
      if (ok) talking();
    });
  }, [talking]);

  const joinListening = useCallback(() => actionsRef.current.join(true), []);

  useEffect(() => {
    let alive = true;
    // One decision per room join, taken on the room session's FIRST state
    // and on no later one: cleared only when the session is replaced (the
    // store's reset). A reconnect of the same session is the controller's to
    // rejoin, and a room that gains cameras later offers Join voice.
    let decided = false;
    // Decided, and waiting for the relay to say voice can be joined (the
    // voice roster's Available flag, which is exactly when it answers a
    // VoiceJoin with a ticket). A call's own creator always waits a moment:
    // the bridge enters the new room's channel after the mint is answered,
    // and a VoiceJoin sent with the first state would be refused. Dropped by
    // the join itself, and by the person joining voice on their own first.
    let armed = false;
    // The lobby's word on the microphone (docs/101 D3), taken with the first
    // joined state whatever that state decides, so a word no join used can't
    // outlive its call and decide a later Rejoin (review of #990).
    let fromLobby: boolean | null = null;
    // A join that went straight to the microphone owes the person the
    // shared channel's notice, unless the call's channel is private. The
    // relay says so only after the bridge has this session in the channel,
    // so the question is asked a moment after Mumble has it, not at once.
    let owesNotice = false;
    let noticeTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubRoom = useRoomStore.subscribe((s) => {
      if (s.status === 'idle') {
        decided = false;
        armed = false;
        fromLobby = null;
        return;
      }
      if (s.status !== 'joined') return;
      if (!decided) {
        decided = true;
        armed = roomHasCameras(s.snapshot) && roomHasVoice(s.snapshot);
        fromLobby = s.snapshot === null ? null : takeLobbyMic(s.snapshot.code);
      }
      if (!armed || !s.voiceAvailable) return;
      armed = false;
      // The room changed its mind meanwhile, or someone was quicker (a click
      // on the bar): nothing to add.
      if (!roomHasCameras(s.snapshot) || !roomHasVoice(s.snapshot)) return;
      if (useVoiceStore.getState().phase !== 'idle') return;
      if (fromLobby !== null) {
        if (!fromLobby || !voiceCaptureSupported()) {
          actionsRef.current.join(true);
          return;
        }
        void actionsRef.current.unmute().then((ok) => {
          if (!alive || !ok) return;
          talking();
          owesNotice = true;
        });
        return;
      }
      if (loadCallMic() !== 'on' || !voiceCaptureSupported()) {
        actionsRef.current.join(true);
        return;
      }
      void microphoneGranted().then((granted) => {
        if (!alive || useVoiceStore.getState().phase !== 'idle') return;
        if (!granted) {
          actionsRef.current.join(true);
          return;
        }
        void actionsRef.current.unmute().then((ok) => {
          if (!alive || !ok) return;
          talking();
          owesNotice = true;
        });
      });
    });
    const unsubVoice = useVoiceStore.subscribe((v, prev) => {
      // In voice by the person's own doing: the room's join is not owed.
      if (inVoice(v.phase)) armed = false;
      if (!owesNotice) return;
      if (!inVoice(v.phase)) {
        owesNotice = false;
        return;
      }
      if (!v.mumbleConnected || prev.mumbleConnected || noticeTimer !== null) return;
      noticeTimer = setTimeout(() => {
        noticeTimer = null;
        if (!owesNotice) return;
        owesNotice = false;
        const voice = useVoiceStore.getState();
        if (voice.phase === 'connected' && !voice.listenOnly && !useRoomStore.getState().voicePrivate) {
          onNoticeRef.current(VOICE_NOTICE);
        }
      }, PRIVACY_SETTLE_MS);
    });
    return () => {
      alive = false;
      unsubRoom();
      unsubVoice();
      if (noticeTimer !== null) clearTimeout(noticeTimer);
    };
  }, [talking]);

  const wrapped = useMemo<VoiceActions>(
    () => ({
      ...actions,
      setMuted: (muted) => {
        if (inCall()) saveCallMic(muted ? 'off' : 'on');
        actions.setMuted(muted);
      },
    }),
    [actions],
  );

  return { actions: wrapped, unmute: canCapture ? unmute : null, joinListening, unmutedOnce };
}
