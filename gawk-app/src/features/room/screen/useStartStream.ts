// "Start streaming here", without leaving the room (docs/44 §4.8, revision
// 2026-12-30). It used to hop to #/broadcast: the room view was gone, and the
// broadcast went live before anyone knew whether the room would carry it, so
// a gated room's streamer ended up live to nobody.
//
// Where the room takes our stream, the click opens the picker
// (useRoomScreenShare), after the terms and the server's publish secret where
// those are called for. Otherwise a dialog over the room comes first:
//   secret      — the room withheld the attach grant. The relay judges the
//                 secret before anything starts, in the session we are in; a
//                 wrong one is said in the dialog, which stays open. Cancel
//                 is back in the room, with nothing started.
//   ready       — one more click after a secret, where the picker can't open
//                 on the one that sent it (pickerOpensAfterAnAnswer).
// A relay from before PresentSecret is asked on a connection of its own
// (room-attach-check.ts), and the right secret joins the room again.
//   unsupported — this browser can't share a screen.

import { useCallback, useEffect, useRef, useState } from 'react';
import { selectCertHashList, useTransportStore } from '../../../state/transportStore';
import type { RoomStatus } from '../../../state/roomStore';
import { checkAttachSecret } from '../../../transport/room-attach-check';
import type { SecretAnswer } from '../../../transport/room-session';
import { pickerOpensAfterAnAnswer, screenShareSupport } from '../../broadcaster/phoneCapture';
import { START_SECRET_REFUSED, secretError } from '../roomCopy';

export type StartStep = 'secret' | 'checking' | 'ready' | 'unsupported' | null;

export interface StartStream {
  step: StartStep;
  // Why the last secret didn't get us in, for the dialog.
  error: string | null;
  // The room carries our stream now: Start may be pressed.
  canStart: boolean;
  begin: () => void;
  submitSecret: (secret: string) => void;
  cancel: () => void;
  // Call inside the click: the picker opens in it.
  start: () => void;
}

export function useStartStream({
  code,
  status,
  attachOk,
  capable,
  onWall,
  startShare,
  presentSecret,
  dialWithSecret,
  forgetDialedSecret,
  clearToast,
}: {
  code: string;
  status: RoomStatus;
  attachOk: boolean;
  capable: boolean;
  // A party wall on its own relay: it withholds the grant and has no secret.
  onWall: boolean;
  startShare: () => void;
  presentSecret: (secret: string) => Promise<SecretAnswer>;
  // Joins the room again with the secret, and takes that back.
  dialWithSecret: (secret: string) => void;
  forgetDialedSecret: () => void;
  clearToast: () => void;
}): StartStream {
  const [step, setStep] = useState<StartStep>(null);
  const [error, setError] = useState<string | null>(null);
  const checkRef = useRef<AbortController | null>(null);
  const endCheck = useCallback(() => {
    checkRef.current?.abort();
    checkRef.current = null;
  }, []);
  useEffect(() => endCheck, [endCheck]);

  // The re-dial with a checked secret: 'sent' until the old session is seen
  // to go, then 'dialing' until the room answers.
  const redialRef = useRef<'sent' | 'dialing' | null>(null);

  // The one from the render the answer arrives in.
  const startShareRef = useRef(startShare);
  startShareRef.current = startShare;

  const begin = () => {
    // The last try's reason is over once the next one begins.
    clearToast();
    // A browser that can't share a screen says so before asking for anything.
    // In a call, startShare says it.
    const unsupported = screenShareSupport() === 'none';
    if (unsupported && !capable) {
      setStep('unsupported');
      return;
    }
    if (!attachOk && !unsupported && !onWall) {
      setError(null);
      setStep('secret');
      return;
    }
    startShare();
  };

  const submitSecret = (secret: string) => {
    endCheck();
    const check = new AbortController();
    checkRef.current = check;
    setError(null);
    setStep('checking');
    void (async () => {
      const presented = await presentSecret(secret);
      if (check.signal.aborted) return;
      if (presented === 'ok') {
        checkRef.current = null;
        if (pickerOpensAfterAnAnswer()) {
          setStep(null);
          startShareRef.current();
        } else {
          setStep('ready');
        }
        return;
      }
      let failed: 'wrong' | 'unavailable' | 'closed';
      if (presented !== 'dial') failed = presented;
      else {
        const { serverUrl } = useTransportStore.getState();
        const certHashHex = selectCertHashList(useTransportStore.getState());
        const answer = await checkAttachSecret({ serverUrl, certHashHex, code, secret }, check.signal);
        if (check.signal.aborted) return;
        if (answer === 'ok') {
          checkRef.current = null;
          redialRef.current = 'sent';
          dialWithSecret(secret);
          setStep('ready');
          return;
        }
        failed = answer === 'refused' ? 'wrong' : 'unavailable';
      }
      checkRef.current = null;
      setError(secretError(failed));
      setStep('secret');
    })();
  };

  const cancel = () => {
    endCheck();
    setStep(null);
  };

  const canStart = status === 'joined' && attachOk;
  const start = () => {
    if (!canStart) return;
    setStep(null);
    startShare();
  };

  // Let in while still asking: the relay's yes came after the wait for it, or
  // to an earlier try. The click it was sent with may be too old for the
  // picker, so there is one more.
  useEffect(() => {
    if (step !== 'secret' || !canStart) return;
    setError(null);
    setStep('ready');
  }, [step, canStart]);

  // The re-dial's answer. A secret the relay took a moment ago and now
  // refuses (it was rotated) is forgotten, which joins the room again as it
  // was, and the dialog asks again. And a room that is over takes the
  // dialog with it.
  useEffect(() => {
    if (redialRef.current !== null) {
      if (status === 'idle' || status === 'connecting') redialRef.current = 'dialing';
      const failed =
        redialRef.current === 'dialing' && (status === 'error' || (status === 'joined' && !attachOk));
      if (failed) {
        redialRef.current = null;
        forgetDialedSecret();
        // Cancelled meanwhile: nobody is waiting for the answer.
        setStep((s) => (s === null ? s : 'secret'));
        setError(START_SECRET_REFUSED);
        return;
      }
      if (redialRef.current === 'dialing' && status === 'joined') redialRef.current = null;
    }
    if (status === 'ended' || status === 'error') {
      endCheck();
      setStep(null);
    }
  }, [status, attachOk, forgetDialedSecret, endCheck]);

  return { step, error, canStart, begin, submitSecret, cancel, start };
}
