import { useCallback, useEffect, useState } from 'react';
import { MAX_ROOM_LABEL_LEN, type RoomState } from '../../transport/wire';
import { mayAttach } from '../../state/roomStore';
import { sanitizeRoomText } from './roomPrefs';
import type { RoomCommands } from './useRoomSession';
import type { OwnBroadcast } from './roomViewTypes';

// Attach (and re-attach) the broadcaster's own broadcast. Idempotent on the
// relay: a mint's first snapshot already carries it, and a reconnected
// broadcaster must re-attach before it can detach.
export function useOwnAttach({
  joined,
  snapshot,
  own,
  nickname,
  commands,
}: {
  joined: boolean;
  snapshot: RoomState | null;
  own: OwnBroadcast | null;
  nickname: string | null;
  commands: RoomCommands;
}) {
  const attachOk = mayAttach(snapshot);
  const ownId = own?.broadcastId ?? null;
  const ownToken = own?.resumeTokenHex ?? null;
  // The stream is labelled with our nickname, always — the relay's form of
  // it once we have one (a guest's assigned name, a de-duplicating suffix),
  // else ours. A rename changes this and the effect re-sends the attach,
  // which refreshes the label on the relay.
  const you = snapshot?.participants.find((p) => p.id === snapshot.yourId) ?? null;
  const shownNickname = you?.nickname ?? nickname ?? '';
  const ownLabel = sanitizeRoomText(shownNickname, MAX_ROOM_LABEL_LEN);
  const ownEpoch = own?.attachEpoch ?? 0;
  // Set by a leave that is taking our stream out first (useRoomLeave); a
  // publish auto-resume meanwhile must not put it back.
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (leaving || !joined || !attachOk || ownId === null || ownToken === null) return;
    commands.attach(ownId, ownToken, ownLabel);
  }, [leaving, joined, attachOk, ownId, ownToken, ownLabel, ownEpoch, commands]);

  // We are in a gated static room that withheld the attach grant, so the
  // effect above sends nothing and our stream stays out of the room. No
  // CommandRejected explains it (none was provoked), so this state is its own
  // visible form: a card when the stage is empty, a pill otherwise, both
  // offering the secret.
  const gatedOut = joined && snapshot !== null && !attachOk && ownId !== null;

  // Detaching the own broadcast: the command goes out here (the session is
  // this screen's), the owner then drops its `own` so no re-attach follows.
  const detachOwn = useCallback(() => {
    if (!own) return;
    commands.detach(own.broadcastId);
    own.onDetach();
  }, [own, commands]);

  return { attachOk, ownId, ownLabel, you, shownNickname, leaving, setLeaving, gatedOut, detachOwn };
}
