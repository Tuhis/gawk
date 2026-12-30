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
//
// A mint refused before its first state is tried again, a second apart, up
// to ten times (review round 1 on #991): the OBS page creates on its first
// live read, a moment before the relay knows the broadcast (docs/102 D5),
// and the relay answers an unknown broadcast's mint 404 before the
// upgrade, which the browser sees as a refusal. Each try is a new mint (a
// remounted view); the wait shows the room view's spinner
// and its "Creating the room…".

import { useEffect, useState } from 'react';
import styles from '../room/room.module.css';
import { GlassPanel } from '../../ui/GlassPanel';
import { RoomView } from '../room/RoomScreen';
import { OBS_ATTACH_RETRIES, OBS_ATTACH_RETRY_MS } from '../room/screen/useObsShare';
import { stashGrant } from '../room/grantHandoff';
import { useRoomStartHold } from '../room/useRoomStartHold';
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
  // Built once from the key; every try dials it again from a fresh mount.
  const [base] = useState<RoomTarget | null>(() => {
    const serverUrl = useTransportStore.getState().serverUrl;
    if (!obsIngestAvailable(serverUrl)) return null;
    const key = loadObsKey(serverUrl);
    if (key === null) return null;
    return { kind: 'mint', broadcastId: key.broadcastId, resumeTokenHex: key.tokenHex, label: loadNickname() ?? '' };
  });

  useRoomStartHold();

  // Each try is a fresh mount of the room view, which is what dials again:
  // useRoomSession keys its dial on the target's content, which is the same.
  // The wait's spinner unmounts the view; `key` keeps the remount explicit.
  const [attempt, setAttempt] = useState(0);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (base === null) return;
    let joined = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = useRoomStore.subscribe((st) => {
      if (st.status === 'joined') joined = true;
      if (joined || timer !== null || st.status !== 'error') return;
      if (st.errorKind !== 'refused' && st.errorKind !== 'notFound') return;
      if (attempt >= OBS_ATTACH_RETRIES) return;
      setWaiting(true);
      timer = setTimeout(() => {
        setWaiting(false);
        setAttempt((a) => a + 1);
      }, OBS_ATTACH_RETRY_MS);
    });
    return () => {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
    };
  }, [base, attempt]);

  useEffect(() => {
    if (base === null) window.location.replace(`${window.location.pathname}${window.location.search}${OBS_PAGE_HASH}${relayQuerySuffix()}`);
  }, [base]);

  // The room's first state: the one event that names it.
  useEffect(() => {
    if (base === null) return;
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
  }, [base]);

  if (base === null) return null;
  if (waiting) {
    return (
      <div className={styles.root}>
        <div className={styles.center}>
          <GlassPanel className={styles.card}>
            <div className={styles.spinner} aria-hidden="true" />
            <p className={styles.cardText}>Creating the room…</p>
          </GlassPanel>
        </div>
      </div>
    );
  }
  return <RoomView key={attempt} target={base} obsArmed />;
}
