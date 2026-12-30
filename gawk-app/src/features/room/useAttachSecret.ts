import { useCallback, useEffect, useState } from 'react';
import { stashGrant, type RoomGrant } from './grantHandoff';

// A secret typed inside the room (the gated-static case: ATTACH_GATED_CARD
// and its pill) wins over whatever grant we arrived with. The grant rides
// RoomHello, so this is a re-dial, not a command — useRoomSession keys its
// dial on it.
export function useAttachSecret({ grant, attachOk, code }: { grant: RoomGrant | null; attachOk: boolean; code: string }) {
  const [attachSecret, setAttachSecret] = useState<string | null>(null);
  const [secretPromptOpen, setSecretPromptOpen] = useState(false);
  // Bumped on every submitted secret, so re-submitting the SAME one still
  // re-dials: after a refused key that is the one thing the participant can
  // usefully do (they may have fixed a typo back to the same string, or the
  // room's secret may have been rotated since).
  const [dialNonce, setDialNonce] = useState(0);
  const effectiveGrant: RoomGrant | null =
    attachSecret === null ? grant : { kind: 'attach', secret: attachSecret };

  // The secret answers the gated-out state. Setting it re-dials, which is
  // how a grant reaches the relay at all.
  const submitAttachSecret = useCallback((secret: string) => {
    setSecretPromptOpen(false);
    setAttachSecret(secret);
    setDialNonce((n) => n + 1);
  }, []);
  // Kept for this tab (grantHandoff.ts), like the one a room link carries, so
  // a reload rejoins with it — but only once the relay has granted ATTACH_OK
  // on it. Stashing a typo would make every reload fail the same way with no
  // field in sight to correct it.
  useEffect(() => {
    if (attachSecret === null || !attachOk || code === '') return;
    stashGrant(code, { kind: 'attach', secret: attachSecret });
  }, [attachSecret, attachOk, code]);

  return { attachSecret, effectiveGrant, dialNonce, secretPromptOpen, setSecretPromptOpen, submitAttachSecret };
}
