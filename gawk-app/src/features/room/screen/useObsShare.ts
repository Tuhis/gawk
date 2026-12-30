// R99 (docs/102): "Share from OBS". The room view keeps this browser's OBS
// stream in the room, as this person's, every time OBS goes live.
//
// - The OBS key in localStorage (features/obs/key.ts) is the broadcast's ID
//   and resume token, which is exactly an Attach's proof (docs/44 D8, D9).
//   Attach goes through the room view's own session, so the attachment is
//   this participant's (ownerPID): in a call the camera rides it and the
//   relay's one-screen rule ends a desktop-app share (docs/100 D21).
// - Armed, the view polls the gateway for the key (the OBS page's poll,
//   also in a hidden tab: OBS or a game is usually in front) and attaches
//   whenever it reads live. OBS's Stop Streaming ends the broadcast with
//   4014 and the relay takes it out of the room (R78); the view stays armed
//   and attaches it again on the next live read (D4).
// - The gateway reports live a moment before the relay knows the broadcast
//   (gawk-whipsim's attachWithRetry): an Attach refused NotFound is retried
//   every second while the poll still reads live (D5).
// - Armed is per room code in session storage (obsRoom.ts): a reload keeps
//   it. Stop sharing, Leave, Cancel, another share of this person's, a
//   removal by a keeper and the room's end disarm (D6).
// - Without a key, arming opens the OBS page in a new tab; the key arrives
//   here through a storage event (D8).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getWhipStatusUrl } from '../../../config';
import { obsWayInOffered } from '../../obs/availability';
import type { ObsKey } from '../../obs/key';
import { readObsArmed, useObsKey, writeObsArmed } from '../../obs/obsRoom';
import { describeObsStatus, MALFORMED_KEY_CAUSE, type Cause } from '../../obs/status';
import { useWhipStatus } from '../../obs/useWhipStatus';
import {
  ROOM_DETACH_REASON_EXPIRED,
  ROOM_DETACH_REASON_PUBLISHER,
  ROOM_REJECT_NOT_FOUND,
} from '../../../transport/wire';

// How long after a NotFound the Attach is sent again, and how often per
// live period (gawk-whipsim's numbers: ten tries a second apart).
export const OBS_ATTACH_RETRY_MS = 1000;
export const OBS_ATTACH_RETRIES = 10;

// - 'off': not armed.
// - 'no-key': armed, and this browser has no OBS key for the server yet.
// - 'waiting': armed with a key; OBS is not live (or not yet read).
// - 'live': the gateway reads live; the stream is (being) attached.
// - 'problem': the gateway refused or ended OBS's stream (the OBS page's
//   red box, `problem` says which).
export type ObsSharePhase = 'off' | 'no-key' | 'waiting' | 'live' | 'problem';

export interface ObsLive {
  broadcastId: string;
  resumeTokenHex: string;
  // Bumped on every go-live and every retry: the room view's attach effect
  // sends the (idempotent) Attach again.
  attachEpoch: number;
}

export interface ObsShare {
  // The server takes OBS and this is a desktop: everything else is hidden.
  offered: boolean;
  phase: ObsSharePhase;
  key: ObsKey | null;
  live: ObsLive | null;
  problem: Cause | null;
  // The OBS page, for this room (a new tab).
  pageHref: string;
  // Share from OBS, in the click: arms; without a key, opens the OBS page.
  arm: () => void;
  // Disarm without a word (Cancel, Leave, the room's end).
  disarm: () => void;
  // Stop sharing: disarm, remembering that this page took the stream out, so
  // its removal is not reported as OBS stopping.
  stop: () => void;
  // Leave with the stream in the room: its removal (the Detach Leave sends)
  // is this page's, but the view stays armed, so `live` and the room's own
  // stream stay put until the relay confirms and the view goes (review of
  // #991: disarming first made Leave close the session at once).
  expectOut: () => void;
  // An attachment the relay removed: true when it was the OBS stream and
  // this hook said what there was to say (or nothing, after stop).
  onRemoval: (broadcastId: string, reason: number) => boolean;
  // A refused Attach: true when it was this stream's and is being retried.
  onAttachRejected: (reason: number) => boolean;
}

interface Options {
  code: string;
  serverUrl: string;
  // A tab that comes armed (the OBS page's Create a new room): the room's
  // code is not known until its first state.
  initiallyArmed?: boolean;
  onStopped: () => void;
}

export function obsPageHref(code: string): string {
  return code === '' ? '#/broadcast/obs' : `#/broadcast/obs?for=${encodeURIComponent(code)}`;
}

export function useObsShare({ code, serverUrl, initiallyArmed = false, onStopped }: Options): ObsShare {
  const offered = obsWayInOffered(serverUrl);
  const [armed, setArmed] = useState(() => offered && (initiallyArmed || readObsArmed(code)));
  // The code arrives with the first state (a mint, a call): the stash is
  // read, or written for a tab that came armed, then.
  useEffect(() => {
    if (!offered || code === '') return;
    if (armed) writeObsArmed(code, true);
    else if (readObsArmed(code)) setArmed(true);
    // `armed` only matters at the code's arrival; arm/disarm write it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offered, code]);

  // Read whenever OBS is offered: the Share arrow names the key's code.
  const key = useObsKey(serverUrl, offered);
  const { read } = useWhipStatus(getWhipStatusUrl(), offered && armed && key !== null ? key.key : null, {
    whileHidden: true,
  });

  let phase: ObsSharePhase = 'off';
  let problem: Cause | null = null;
  if (offered && armed) {
    if (key === null) phase = 'no-key';
    else if (read?.kind === 'malformed-key') {
      phase = 'problem';
      problem = MALFORMED_KEY_CAUSE;
    } else if (read?.kind === 'ok') {
      const view = describeObsStatus(read.status, key.broadcastId);
      if (view.kind === 'live') phase = 'live';
      else if (view.kind === 'stopped' || view.kind === 'refused') {
        phase = 'problem';
        problem = view.reason;
      } else phase = 'waiting';
    } else phase = 'waiting';
  }

  // A new epoch on every go-live, counted in the render that sees it (state
  // derived during render), so the stream appears once, with its epoch, and
  // the attach effect sends one Attach; retries add their own.
  const [epoch, setEpoch] = useState(0);
  const [liveSeen, setLiveSeen] = useState(false);
  const retriesRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isLive = phase === 'live';
  if (isLive !== liveSeen) {
    setLiveSeen(isLive);
    if (isLive) setEpoch((e) => e + 1);
  }
  const isLiveRef = useRef(isLive);
  isLiveRef.current = isLive;
  useEffect(() => {
    if (isLive) {
      retriesRef.current = 0;
      return;
    }
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, [isLive]);
  useEffect(
    () => () => {
      if (retryTimerRef.current !== null) clearTimeout(retryTimerRef.current);
    },
    [],
  );
  const scheduleAttach = useCallback(() => {
    if (retryTimerRef.current !== null || retriesRef.current >= OBS_ATTACH_RETRIES) return;
    retriesRef.current += 1;
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      if (isLiveRef.current) setEpoch((e) => e + 1);
    }, OBS_ATTACH_RETRY_MS);
  }, []);

  const keyId = key?.broadcastId ?? null;
  const keyToken = key?.tokenHex ?? null;
  const live = useMemo<ObsLive | null>(
    () => (isLive && liveSeen && keyId !== null && keyToken !== null ? { broadcastId: keyId, resumeTokenHex: keyToken, attachEpoch: epoch } : null),
    [isLive, liveSeen, keyId, keyToken, epoch],
  );

  const codeRef = useRef(code);
  codeRef.current = code;
  const disarm = useCallback(() => {
    writeObsArmed(codeRef.current, false);
    setArmed(false);
  }, []);
  // The stream this page took out itself: its removal says nothing.
  const stoppedRef = useRef<string | null>(null);
  const stop = useCallback(() => {
    stoppedRef.current = keyId;
    disarm();
  }, [keyId, disarm]);
  const expectOut = useCallback(() => {
    stoppedRef.current = keyId;
  }, [keyId]);
  const pageHref = obsPageHref(code);
  const arm = useCallback(() => {
    if (!offered) return;
    stoppedRef.current = null;
    writeObsArmed(codeRef.current, true);
    setArmed(true);
    if (key === null) window.open(obsPageHref(codeRef.current), '_blank', 'noopener');
  }, [offered, key]);

  const onStoppedRef = useRef(onStopped);
  onStoppedRef.current = onStopped;
  const onRemoval = useCallback(
    (broadcastId: string, reason: number) => {
      if (keyId === null || broadcastId !== keyId) return false;
      if (stoppedRef.current === broadcastId) {
        stoppedRef.current = null;
        return true;
      }
      if (!armed) return false;
      // OBS stopped (4014), or vanished past the grace: stay armed, and if
      // the poll still reads live (a stop and a start between two polls),
      // attach again.
      if (reason === ROOM_DETACH_REASON_PUBLISHER || reason === ROOM_DETACH_REASON_EXPIRED) {
        onStoppedRef.current();
        if (isLiveRef.current) scheduleAttach();
        return true;
      }
      // A keeper removed it, the person was removed, the room is ending:
      // the room's own toast says so, and nothing puts it back.
      disarm();
      return false;
    },
    [keyId, armed, disarm, scheduleAttach],
  );

  const onAttachRejected = useCallback(
    (reason: number) => {
      if (!isLiveRef.current || reason !== ROOM_REJECT_NOT_FOUND) return false;
      if (retriesRef.current >= OBS_ATTACH_RETRIES) return false;
      scheduleAttach();
      return true;
    },
    [scheduleAttach],
  );

  return { offered, phase, key, live, problem, pageHref, arm, disarm, stop, expectOut, onRemoval, onAttachRejected };
}
