import { useState } from 'react';
import type { RoomState } from '../../transport/wire';
import type { RoomTarget } from '../../transport/room-session';
import { roomUnderstandsAsk } from '../../state/roomStore';
import type { Admission } from './ask/useAdmission';
import { INVITE_ASK_ON, INVITE_ASK_UNSUPPORTED } from './roomCopy';

// D15 (docs/100): what the relay made of the creator's "Ask before people
// join", for the invite card. Trusted only once confirmed: a relay that does
// not know the setting ignores `ask=1` and mints an open call.
export function useInviteAskLine({
  admission,
  target,
  snapshot,
}: {
  admission: Admission;
  target: RoomTarget;
  snapshot: RoomState | null;
}): string | null {
  const askRequested = target.kind === 'call' && target.ask === true;
  // Once the relay has said the call asks, a later "off" is its creator's
  // setting, not an older relay: the unsupported line is D15's answer at
  // mint only (review of #965 round 1).
  const [askConfirmed, setAskConfirmed] = useState(false);
  if (admission.on && !askConfirmed) setAskConfirmed(true);
  return admission.on
    ? INVITE_ASK_ON
    : askRequested && !askConfirmed && snapshot !== null && (!roomUnderstandsAsk(snapshot) || admission.known)
      ? INVITE_ASK_UNSUPPORTED
      : null;
}
