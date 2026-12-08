// R97 AJ11 (docs/100 §5.11, D18-D24): "Share from the desktop app" in a call
// shares as the person who clicked.
//
// - The click sends ShareHandoff; the relay answers this participant alone
//   with a one-time share ticket and a claim key. The desktop app is opened
//   with the ticket in the gawk:// link (and nowhere else: it is never
//   stored), the claim key goes to session storage. With no answer in 2 s,
//   or a refusal (a room without cameras answers Unsupported), the app is
//   opened without a ticket, as before R97. A relay that did not grant this
//   session ROOM_CAP_ASK is older than R97 for certain (only an R97 relay
//   grants it, docs/100 D11): it is not asked at all, and the app opens at
//   once, as it did before R97.
// - While the desktop app shares, its attachment is this person's (the
//   camera roster's stream owners say so): the call bar's button is Stop
//   sharing, "Sharing from the desktop app", and it sends Detach for that
//   broadcast (D22). The relay then ends the desktop app's share.
// - One screen per person (D21): the relay ends the desktop app's share when
//   the browser shares, and the browser's when the desktop app does, telling
//   this page "moved to the desktop app", which ends the browser's capture.
//   Every end of the desktop share this page did not ask for is a toast.
// - A reload (D23): on every new connection's first state the claim key, if
//   one is kept for the room, is sent as ClaimShare.

import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';
import { roomUnderstandsAsk, streamOwnerOf, useRoomStore } from '../../../state/roomStore';
import { bytesToHex, hexToBytes } from '../../../transport/connection';
import {
  ROOM_COMMAND_CLAIM_SHARE,
  ROOM_COMMAND_SHARE_HANDOFF,
  ROOM_SHARE_ENDED_BROWSER,
  ROOM_SHARE_ENDED_TO_DESKTOP,
} from '../../../transport/wire';
import { launchDesktopLink } from '../../../lib/desktopLink';
import type { RoomCommands } from '../useRoomSession';
import { shareEndedNote } from '../roomCopy';
import { clearShareClaim, readShareClaim, saveShareClaim } from './shareClaim';

// How long Share from the desktop app waits for the ticket.
export const SHARE_HANDOFF_TIMEOUT_MS = 2000;

interface Options {
  commandsRef: RefObject<RoomCommands | null>;
  // A call (a room with cameras, joined): only there is there a ticket.
  capable: boolean;
  // The gawk:// link, with the share ticket (hex) or without one.
  buildLink: (shareHex: string | null) => string;
  // The browser's own broadcasts in the room (its shared screen, a hosting
  // broadcaster's stream): never the desktop app's.
  ownIds: readonly (string | null)[];
  // The desktop app took the screen over: end the browser's capture.
  onMovedToDesktop: () => void;
  showToast: (text: string) => void;
}

export interface DesktopShare {
  // Call in the click: opens the desktop app, with a ticket where there is one.
  shareFromDesktop: () => void;
  // The desktop app's broadcast in the room, as this person's, or null.
  companionId: string | null;
  // Stop sharing from the call (D22).
  stopCompanion: () => void;
  // The room session's answer to ShareHandoff.
  onShareHandoff: (ticket: Uint8Array, claimKey: Uint8Array) => void;
  // A CommandRejected for ShareHandoff or ClaimShare: true when handled.
  onRejected: (command: number) => boolean;
  // An attachment the relay removed was the desktop app's: this hook says
  // it (or nothing, when this page stopped it). True when it was one.
  onRemoval: (broadcastId: string) => boolean;
}

export function useDesktopShare({ commandsRef, capable, buildLink, ownIds, onMovedToDesktop, showToast }: Options): DesktopShare {
  const snapshot = useRoomStore((s) => s.snapshot);
  const owners = useRoomStore((s) => s.streamOwners);
  const lastShareEnded = useRoomStore((s) => s.lastShareEnded);
  const cbRef = useRef({ buildLink, onMovedToDesktop, showToast });
  cbRef.current = { buildLink, onMovedToDesktop, showToast };

  const ownKey = ownIds.filter((x) => x !== null).join(',');
  const companionId = useMemo(() => {
    if (!capable || snapshot === null) return null;
    const own = new Set(ownKey === '' ? [] : ownKey.split(','));
    const a = snapshot.attachments.find(
      (x) => !own.has(x.broadcastId) && streamOwnerOf(owners, x.broadcastId) === snapshot.yourId,
    );
    return a?.broadcastId ?? null;
  }, [capable, snapshot, owners, ownKey]);

  // Every desktop-app broadcast seen as ours, so its removal is ours to say
  // even after the roster stopped listing it; and the ones this page stopped.
  const companionsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (companionId !== null) companionsRef.current.add(companionId);
  }, [companionId]);
  const stoppedRef = useRef<Set<string>>(new Set());

  const pendingRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const launchPlain = useCallback(() => {
    if (pendingRef.current !== null) {
      clearTimeout(pendingRef.current);
      pendingRef.current = null;
    }
    launchDesktopLink(cbRef.current.buildLink(null));
  }, []);
  useEffect(
    () => () => {
      if (pendingRef.current !== null) clearTimeout(pendingRef.current);
    },
    [],
  );

  const shareFromDesktop = useCallback(() => {
    if (pendingRef.current !== null) return;
    const knowsShare = roomUnderstandsAsk(useRoomStore.getState().snapshot);
    if (!capable || !knowsShare || !commandsRef.current?.shareHandoff()) {
      launchDesktopLink(cbRef.current.buildLink(null));
      return;
    }
    pendingRef.current = setTimeout(() => {
      pendingRef.current = null;
      launchDesktopLink(cbRef.current.buildLink(null));
    }, SHARE_HANDOFF_TIMEOUT_MS);
  }, [capable, commandsRef]);

  const onShareHandoff = useCallback((ticket: Uint8Array, claimKey: Uint8Array) => {
    // Only an answer to this page's own click opens anything.
    if (pendingRef.current === null) return;
    clearTimeout(pendingRef.current);
    pendingRef.current = null;
    const code = useRoomStore.getState().snapshot?.code;
    if (code) saveShareClaim(code, bytesToHex(claimKey));
    launchDesktopLink(cbRef.current.buildLink(bytesToHex(ticket)));
  }, []);

  const onRejected = useCallback(
    (command: number) => {
      if (command === ROOM_COMMAND_SHARE_HANDOFF) {
        if (pendingRef.current !== null) launchPlain();
        return true;
      }
      // A claim that found nothing: the share it named is over.
      return command === ROOM_COMMAND_CLAIM_SHARE;
    },
    [launchPlain],
  );

  // The share is over once its tile leaves (or this page stops it): its
  // claim key goes, so no later reconnect claims it again.
  const forgetClaim = () => {
    const code = useRoomStore.getState().snapshot?.code;
    if (code) clearShareClaim(code);
  };

  const stopCompanion = useCallback(() => {
    if (companionId === null) return;
    stoppedRef.current.add(companionId);
    commandsRef.current?.detach(companionId);
    forgetClaim();
  }, [companionId, commandsRef]);

  const onRemoval = useCallback((broadcastId: string) => {
    if (!companionsRef.current.has(broadcastId)) return false;
    companionsRef.current.delete(broadcastId);
    forgetClaim();
    if (stoppedRef.current.delete(broadcastId)) return true;
    cbRef.current.showToast(shareEndedNote(ROOM_SHARE_ENDED_BROWSER));
    return true;
  }, []);

  // What the relay told this page about its desktop share (D21).
  const handledEndRef = useRef(lastShareEnded);
  useEffect(() => {
    if (lastShareEnded === null || handledEndRef.current === lastShareEnded) return;
    handledEndRef.current = lastShareEnded;
    if (lastShareEnded.reason === ROOM_SHARE_ENDED_TO_DESKTOP) cbRef.current.onMovedToDesktop();
    cbRef.current.showToast(shareEndedNote(lastShareEnded.reason));
  }, [lastShareEnded]);

  // D23: claim the share back on every connection's first state.
  useEffect(() => {
    let claimed = -1;
    const claim = (s: ReturnType<typeof useRoomStore.getState>) => {
      if (s.status !== 'joined' || s.snapshot === null || claimed === s.connection) return;
      claimed = s.connection;
      const key = readShareClaim(s.snapshot.code);
      if (key !== null) commandsRef.current?.claimShare(hexToBytes(key));
    };
    claim(useRoomStore.getState());
    return useRoomStore.subscribe(claim);
  }, [commandsRef]);

  return { shareFromDesktop, companionId, stopCompanion, onShareHandoff, onRejected, onRemoval };
}
