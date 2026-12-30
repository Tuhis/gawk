import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { RoomTarget } from '../../transport/room-session';
import { bytesToHex } from '../../transport/connection';
import { useRoomStore } from '../../state/roomStore';
import { parseGrant, readGrant, type RoomGrant } from '../room/grantHandoff';
import { takeRoomReturn } from '../room/roomReturn';
import { loadNickname } from '../room/roomPrefs';
import { parseRoomLink } from '../../lib/roomCode';

// A room chosen before the broadcast is live, joined — or, for `create`,
// minted — the moment it is. `nickname` undefined ⇒ the room view asks /
// remembers as usual; a string or null is an answer the hop from a room
// already has (roomReturn.ts).
export type PendingRoom =
  | { kind: 'join'; code: string; grant: RoomGrant | null; nickname: string | null | undefined }
  | { kind: 'create' };

// The broadcast page's room: the one it is in, the one it waits to join,
// and the Room sheet's fields.
export function useBroadcastRoomState(linkNickname: string | null) {
  // `roomTarget` set ⇒ the page renders the room view in place of the
  // preview, with the publish session untouched — no hash change, the
  // broadcast never stops.
  //
  // A room can only be joined by a LIVE broadcast (the attach is proven with
  // the resume token, which does not exist before the relay minted the ID),
  // so a room chosen before the stream starts becomes `pendingRoom`: the
  // page shows what it will join, and the join fires by itself the moment
  // the broadcast is live. Sources: a room's "start streaming here"
  // (roomReturn.ts — carrying the nickname already answered there), a
  // `#/broadcast?room=` link (the same stash, no nickname yet), and the
  // Room panel's join or create used from the pre-start card.
  const [roomReturn] = useState(takeRoomReturn);
  const [pendingRoom, setPendingRoom] = useState<PendingRoom | null>(() =>
    roomReturn
      ? { kind: 'join', code: roomReturn.code, grant: readGrant(roomReturn.code), nickname: roomReturn.nickname }
      : null,
  );
  // The nickname to bring into the room view without asking: the hop's
  // answer, else the room view asks / remembers as usual (undefined).
  const [roomNickname, setRoomNickname] = useState<string | null | undefined>(() =>
    roomReturn ? roomReturn.nickname : undefined,
  );
  // One field for a code or a link (parseRoomLink reads both).
  const [roomDraft, setRoomDraft] = useState('');
  const [roomPanelOpen, setRoomPanelOpen] = useState(false);
  // The name is one line ("Joining as …") until Change opens its field; it
  // opens by itself when there is no name yet. Escape restores the name the
  // edit started from.
  const [nameEditing, setNameEditing] = useState(false);
  const focusNameRef = useRef(false);
  const nameBeforeEditRef = useRef('');
  const [roomTarget, setRoomTarget] = useState<RoomTarget | null>(null);
  const [roomGrant, setRoomGrant] = useState<RoomGrant | null>(null);
  // The room view as the publish callbacks see it: they are made once per
  // start, so they read the current room through refs, and leaving updates
  // the ref at once (an onError and the onEnded after it land in one tick).
  const roomTargetRef = useRef<RoomTarget | null>(null);
  const roomGrantRef = useRef<RoomGrant | null>(null);
  useLayoutEffect(() => {
    roomTargetRef.current = roomTarget;
    roomGrantRef.current = roomGrant;
  }, [roomTarget, roomGrant]);
  // The page's room exists only for a live broadcast, so any end of the
  // broadcast takes the page out of the room view (the room session, and
  // any voice call in it, close with the view). A normal end keeps the room
  // as the pending room, so Start rejoins it — the desktop's stop-then-resume
  // shape (docs/64 D9) — as its creator when the room handed us the token.
  // A failure only leaves: its card says what happened.
  const leaveRoomWithBroadcast = useCallback((keepPending: boolean) => {
    const target = roomTargetRef.current;
    if (!target) return;
    roomTargetRef.current = null;
    setRoomTarget(null);
    if (!keepPending) return;
    const snap = useRoomStore.getState().snapshot;
    const code = target.kind === 'join' ? target.code : (snap?.code ?? '');
    if (code === '') return; // a mint that never got its code: nothing to rejoin
    const sameRoom = snap !== null && snap.code.toLowerCase() === code.toLowerCase();
    const grant: RoomGrant | null =
      sameRoom && snap.creatorToken.length > 0
        ? { kind: 'creator', tokenHex: bytesToHex(snap.creatorToken) }
        : roomGrantRef.current;
    setPendingRoom({ kind: 'join', code, grant, nickname: undefined });
  }, []);
  // A link's name prefills the field only when no name is remembered (a
  // remembered one wins); while it is still the name in the field, the room
  // view asks before using it.
  const [linkNick] = useState(() => (loadNickname() === null ? linkNickname : null));
  const [roomLabel, setRoomLabel] = useState(() => roomReturn?.nickname ?? linkNick ?? loadNickname() ?? '');
  // R79 (docs/80 D14, §11.1 C3): the new room asks for voice. Offered without
  // knowing whether the relay has a bridge — the mint is the first moment it
  // could say — and a relay without one ignores the request.
  const [roomVoice, setRoomVoice] = useState(false);
  // No cameras here (docs/95 D18): a room with cameras is a call, and a call
  // starts from "Start a call".
  const [roomNote, setRoomNote] = useState<string | null>(null);
  // Set by the own tile's Detach: the broadcast stays live and the
  // broadcaster stays in the room as a participant; no re-attach follows.
  const [ownDetached, setOwnDetached] = useState(false);

  return {
    roomReturn,
    pendingRoom,
    setPendingRoom,
    roomNickname,
    setRoomNickname,
    roomDraft,
    setRoomDraft,
    roomPanelOpen,
    setRoomPanelOpen,
    nameEditing,
    setNameEditing,
    focusNameRef,
    nameBeforeEditRef,
    roomTarget,
    setRoomTarget,
    roomGrant,
    setRoomGrant,
    leaveRoomWithBroadcast,
    linkNick,
    roomLabel,
    setRoomLabel,
    roomVoice,
    setRoomVoice,
    roomNote,
    setRoomNote,
    ownDetached,
    setOwnDetached,
  };
}

export type BroadcastRoomState = ReturnType<typeof useBroadcastRoomState>;

// The two ways into a room from the broadcast page: join a code or link,
// or create one.
export function useBroadcastRoomActions({
  room,
  canMint,
  broadcastId,
  resumeTokenRef,
}: {
  room: BroadcastRoomState;
  // The broadcast is live with its ID and resume token: a room can be
  // joined or minted now.
  canMint: boolean;
  broadcastId: string | null;
  resumeTokenRef: RefObject<string | null>;
}) {
  const {
    pendingRoom,
    setPendingRoom,
    setRoomNickname,
    roomDraft,
    roomPanelOpen,
    setRoomPanelOpen,
    setNameEditing,
    setRoomTarget,
    setRoomGrant,
    roomLabel,
    roomVoice,
    setRoomNote,
    setOwnDetached,
  } = room;
  const enterRoom = useCallback((target: RoomTarget, grant: RoomGrant | null) => {
    setRoomGrant(grant);
    setOwnDetached(false);
    setRoomNote(null);
    setRoomPanelOpen(false);
    setPendingRoom(null);
    setRoomTarget(target);
  }, []);
  // A join chosen before the stream is live waits for it (see pendingRoom).
  const joinRoom = useCallback(
    (code: string, grant: RoomGrant | null) => {
      if (canMint) {
        enterRoom({ kind: 'join', code }, grant);
        return;
      }
      setPendingRoom({ kind: 'join', code, grant, nickname: undefined });
      setRoomNote(null);
      setRoomPanelOpen(false);
    },
    [canMint, enterRoom],
  );
  const mintRoom = useCallback(() => {
    const token = resumeTokenRef.current;
    if (!broadcastId || !token) return;
    enterRoom(
      {
        kind: 'mint',
        broadcastId,
        resumeTokenHex: token,
        label: roomLabel.trim(),
        ...(roomVoice ? { voice: true } : {}),
      },
      null,
    );
  }, [broadcastId, roomLabel, roomVoice, enterRoom]);
  // A room is minted from a running broadcast; asked for before the
  // stream is live, it waits the same way a join does.
  const newRoom = useCallback(() => {
    if (canMint) {
      mintRoom();
      return;
    }
    setPendingRoom({ kind: 'create' });
    setRoomNote(null);
    setRoomPanelOpen(false);
  }, [canMint, mintRoom]);
  // What the one field reads, as the user types: a link's code and whether
  // it carries a key. A bare code needs no echo.
  const roomDraftParsed = parseRoomLink(roomDraft);
  const roomDraftIsLink = roomDraftParsed !== null && roomDraftParsed.code !== roomDraft.trim();
  const roomDraftGrant = roomDraftParsed?.grant ? parseGrant(roomDraftParsed.grant) : null;
  const joinRoomFromDraft = useCallback(() => {
    const parsed = parseRoomLink(roomDraft);
    if (!parsed) {
      setRoomNote('That isn’t a room code or link.');
      return;
    }
    // The link's own grant wins; else a grant a native launch stashed for
    // this code (grantHandoff.ts) still applies. A static room's attach
    // secret is not asked for here: a gated room admits us as a watcher and
    // the room view asks for it (ATTACH_GATED_CARD, AttachSecretPrompt).
    joinRoom(parsed.code, parsed.grant ? parseGrant(parsed.grant) : readGrant(parsed.code));
  }, [roomDraft, joinRoom]);
  const toggleRoomPanel = useCallback(() => {
    if (!roomPanelOpen) setNameEditing(roomLabel.trim() === '');
    setRoomPanelOpen(!roomPanelOpen);
  }, [roomPanelOpen, roomLabel]);
  // The pending room joins (or is minted) the moment the broadcast is live:
  // ID minted, resume token in hand (both arrive before onSourceStream flips
  // the stage). The hop's nickname answer, if any, goes with a join.
  useEffect(() => {
    if (!pendingRoom || !canMint) return;
    if (pendingRoom.kind === 'create') {
      mintRoom();
      return;
    }
    if (pendingRoom.nickname !== undefined) setRoomNickname(pendingRoom.nickname);
    enterRoom({ kind: 'join', code: pendingRoom.code }, pendingRoom.grant);
  }, [pendingRoom, canMint, enterRoom, mintRoom]);

  return { newRoom, roomDraftParsed, roomDraftIsLink, roomDraftGrant, joinRoomFromDraft, toggleRoomPanel };
}
