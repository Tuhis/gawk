// R99 (docs/102 D9): the OBS page's Create a new room, the route
// `#/broadcast/obs/room`. A dynamic room is minted from a live broadcast
// (docs/44 §4.4), and the OBS key is that broadcast's ID and resume token,
// so this is the room view with a mint target built from the key. The view
// comes armed for OBS (useObsShare), so the stream goes back into the room
// on every later go-live.
//
// Once the relay answers, the address becomes the room's own link by
// history.replaceState, as #/call does (CallStarter): no hashchange fires,
// so the creator's session lives on. The creator token goes to the tab's
// grant stash and the room's code is armed at the same moment, so a reload
// (now #/room/<code>) is still the creator and still keeps OBS in the room.
//
// Without a key, or on a server that takes no OBS, there is nothing to mint
// from: back to the OBS page.

import { useEffect, useState } from 'react';
import { RoomView } from '../room/RoomScreen';
import { stashGrant } from '../room/grantHandoff';
import { loadNickname } from '../room/roomPrefs';
import { relayQuerySuffix } from '../../lib/shareLink';
import { useRoomStore } from '../../state/roomStore';
import { useTransportStore } from '../../state/transportStore';
import { bytesToHex } from '../../transport/connection';
import type { RoomTarget } from '../../transport/room-session';
import { obsIngestAvailable } from './availability';
import { loadObsKey } from './key';
import { writeObsArmed } from './obsRoom';

export const OBS_PAGE_HASH = '#/broadcast/obs';

export function ObsRoomStarter() {
  // Decided once: the target is a dial input, and a new object would be a
  // second mint.
  const [target] = useState<RoomTarget | null>(() => {
    const serverUrl = useTransportStore.getState().serverUrl;
    if (!obsIngestAvailable(serverUrl)) return null;
    const key = loadObsKey(serverUrl);
    if (key === null) return null;
    return { kind: 'mint', broadcastId: key.broadcastId, resumeTokenHex: key.tokenHex, label: loadNickname() ?? '' };
  });

  useEffect(() => {
    if (target === null) window.location.replace(`${window.location.pathname}${window.location.search}${OBS_PAGE_HASH}${relayQuerySuffix()}`);
  }, [target]);

  // The room's first state: the one event that names it.
  useEffect(() => {
    if (target === null) return;
    let done = false;
    return useRoomStore.subscribe((st) => {
      if (done || st.status !== 'joined' || st.snapshot === null) return;
      done = true;
      const { code, creatorToken } = st.snapshot;
      if (creatorToken.length > 0) stashGrant(code, { kind: 'creator', tokenHex: bytesToHex(creatorToken) });
      writeObsArmed(code, true);
      const hash = `#/room/${encodeURIComponent(code)}${relayQuerySuffix()}`;
      try {
        window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}${hash}`);
      } catch {
        // A sandboxed frame keeps #/broadcast/obs/room; the room is unaffected.
      }
    });
  }, [target]);

  if (target === null) return null;
  return <RoomView target={target} obsArmed />;
}
