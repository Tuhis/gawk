import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { SecretAnswer } from '../../transport/room-session';
import { stashGrant, type RoomGrant } from './grantHandoff';
import { secretError as errorFor } from './roomCopy';
import type { RoomCommands } from './useRoomSession';

// The room's attach secret, typed inside the room (docs/44 §4.8). It is
// presented in the session we have, so the room, its voice and its cameras
// go on. Where that session can't be asked (an older relay, too many tries)
// or there is none (a refused join's card), it goes on a new dial instead:
// useRoomSession keys its dial on the grant.
export function useAttachSecret({
  grant,
  attachOk,
  joined,
  code,
  commandsRef,
}: {
  grant: RoomGrant | null;
  attachOk: boolean;
  joined: boolean;
  code: string;
  commandsRef: RefObject<RoomCommands | null>;
}) {
  const [dialedSecret, setDialedSecret] = useState<string | null>(null);
  // Taken inside the room: nothing to dial, but what a later refusal is about.
  const [acceptedSecret, setAcceptedSecret] = useState<string | null>(null);
  const [secretPromptOpen, setSecretPromptOpen] = useState(false);
  const [secretChecking, setSecretChecking] = useState(false);
  const [secretError, setSecretError] = useState<string | null>(null);
  // Bumped on every submitted secret, so re-submitting the SAME one still
  // re-dials: after a refused key that is the one thing the participant can
  // usefully do (they may have fixed a typo back to the same string, or the
  // room's secret may have been rotated since).
  const [dialNonce, setDialNonce] = useState(0);
  const effectiveGrant: RoomGrant | null =
    dialedSecret === null ? grant : { kind: 'attach', secret: dialedSecret };

  // Joins again with the secret.
  const dialWithSecret = useCallback((secret: string) => {
    setSecretPromptOpen(false);
    setAcceptedSecret(null);
    setDialedSecret(secret);
    setDialNonce((n) => n + 1);
  }, []);
  // Back to the grant we arrived with: a secret that failed on the re-dial
  // must not keep us out of a room we were in.
  const forgetDialedSecret = useCallback(() => setDialedSecret(null), []);

  const presentSecret = useCallback(
    async (secret: string): Promise<SecretAnswer> =>
      (await commandsRef.current?.presentSecret(secret)) ?? 'unavailable',
    [commandsRef],
  );

  // The prompt for a stream that is live and kept out. `asked` tells the
  // answer to the prompt that is open from one that was cancelled.
  const askedRef = useRef(0);
  const openSecretPrompt = useCallback(() => {
    setSecretError(null);
    setSecretPromptOpen(true);
  }, []);
  const cancelSecretPrompt = useCallback(() => {
    askedRef.current++;
    setSecretChecking(false);
    setSecretPromptOpen(false);
  }, []);
  const submitSecretPrompt = useCallback(
    async (secret: string) => {
      if (!joined) {
        dialWithSecret(secret);
        return;
      }
      const asked = ++askedRef.current;
      setSecretError(null);
      setSecretChecking(true);
      const answer = await presentSecret(secret);
      if (asked !== askedRef.current) return;
      setSecretChecking(false);
      if (answer === 'dial') dialWithSecret(secret);
      else if (answer === 'ok') setSecretPromptOpen(false);
      else setSecretError(errorFor(answer));
    },
    [joined, dialWithSecret, presentSecret],
  );

  // Let in while still asking (a yes after the wait for it): nothing to ask.
  useEffect(() => {
    if (secretPromptOpen && attachOk) cancelSecretPrompt();
  }, [secretPromptOpen, attachOk, cancelSecretPrompt]);

  // Kept for this tab (grantHandoff.ts), like the one a room link carries, so
  // a reload rejoins with it — but only once the relay has granted ATTACH_OK
  // on it. Stashing a typo would make every reload fail the same way with no
  // field in sight to correct it.
  const attachSecret = acceptedSecret ?? dialedSecret;
  useEffect(() => {
    if (attachSecret === null || !attachOk || code === '') return;
    stashGrant(code, { kind: 'attach', secret: attachSecret });
  }, [attachSecret, attachOk, code]);

  return {
    attachSecret,
    effectiveGrant,
    dialNonce,
    dialWithSecret,
    forgetDialedSecret,
    presentSecret,
    // useRoomSession's word that the relay took one, however late.
    onSecretAccepted: setAcceptedSecret,
    secretPromptOpen,
    secretChecking,
    secretError,
    openSecretPrompt,
    cancelSecretPrompt,
    submitSecretPrompt,
  };
}
