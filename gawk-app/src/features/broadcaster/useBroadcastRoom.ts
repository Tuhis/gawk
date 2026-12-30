import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { RoomTarget } from '../../transport/room-session';
import { bytesToHex } from '../../transport/connection';
import { useRoomStore } from '../../state/roomStore';
import { parseGrant, readGrant, type RoomGrant } from '../room/grantHandoff';
import { takeRoomReturn } from '../room/roomReturn';
import { loadNickname, saveNickname } from '../room/roomPrefs';
import { parseRoomLink } from '../../lib/roomCode';

// The toast when the server opened no room for the stream (none offered, or
// all taken). The stream itself is fine.
export const ROOM_NOT_OPENED = 'No room opened, but you’re live.';

const ROOM_NOT_OPENED_MS = 8000;

// What going live does about a room: create one, join one, or neither.
export type RoomChoice = 'new' | 'join' | 'none';

// Start with "Join a friend’s room" chosen and no usable code.
export const ROOM_CODE_NEEDED = 'Add the room’s code or link, or choose another option.';
export const ROOM_CODE_UNREADABLE = 'That isn’t a room code or link.';

// What the one field reads: a link's own grant wins; else a grant a native
// launch stashed for this code (grantHandoff.ts) still applies. A static
// room's attach secret is not asked for here: a gated room admits us as a
// watcher and the room view asks for it (ATTACH_GATED_CARD).
function readDraft(text: string): PendingRoom | null {
  const parsed = parseRoomLink(text);
  if (!parsed) return null;
  return { code: parsed.code, grant: parsed.grant ? parseGrant(parsed.grant) : readGrant(parsed.code), nickname: undefined };
}

// A room to join chosen before the broadcast is live, joined the moment it
// is. `ours` is the stream's own room from before a Stop, which the relay may
// have closed since: then a new one is opened. `nickname` undefined ⇒ the room view asks /
// remembers as usual; a string or null is an answer the hop from a room
// already has (roomReturn.ts).
export interface PendingRoom {
  code: string;
  grant: RoomGrant | null;
  nickname: string | null | undefined;
  ours?: boolean;
}

// The broadcast page's room: the one it is in, the one it waits to join,
// and the Room fields of the Settings sheet.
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
  // code typed in Settings before the start. Otherwise the stream opens a
  // room of its own, unless "No room" is chosen.
  const [roomReturn] = useState(takeRoomReturn);
  const [joinTarget, setJoinTarget] = useState<PendingRoom | null>(() =>
    roomReturn
      ? { code: roomReturn.code, grant: readGrant(roomReturn.code), nickname: roomReturn.nickname }
      : null,
  );
  // Settings' choice and the start card's chip are one thing: the chip says
  // it, its X makes it 'none' (owner, 2026-12-29). It holds for this visit;
  // the next one starts at 'new' again.
  const [roomChoice, setRoomChoice] = useState<RoomChoice>(roomReturn ? 'join' : 'new');
  const pendingRoom = roomChoice === 'join' ? joinTarget : null;
  // The room the page is in is the stream's own, opened without being asked
  // for by name: a refusal falls back to the plain stream, not to a card.
  const [inOwnRoom, setInOwnRoom] = useState(false);
  const inOwnRoomRef = useRef(false);
  // The nickname to bring into the room view without asking: the hop's
  // answer, else the room view asks / remembers as usual (undefined).
  const [roomNickname, setRoomNickname] = useState<string | null | undefined>(() =>
    roomReturn ? roomReturn.nickname : undefined,
  );
  // One field for a code or a link (parseRoomLink reads both).
  const [roomDraft, setRoomDraft] = useState(roomReturn?.code ?? '');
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
    inOwnRoomRef.current = inOwnRoom;
  }, [roomTarget, roomGrant, inOwnRoom]);
  // The page's room exists only for a live broadcast, so any end of the
  // broadcast takes the page out of the room view (the room session, and
  // any voice call in it, close with the view). The room is kept as the
  // pending room, so Start rejoins it — the desktop's stop-then-resume shape
  // (docs/64 D9) — as its creator when the room handed us the token. A
  // failure keeps it too: the relay still has the broadcast in that room, and
  // refuses to mint another for it. `stopped`: the relay was told that the
  // broadcast is over, which takes it out of the room there.
  const heldRoomRef = useRef<string | null>(null);
  const leaveRoomWithBroadcast = useCallback((stopped: boolean) => {
    const target = roomTargetRef.current;
    if (stopped) heldRoomRef.current = null;
    if (!target) return;
    roomTargetRef.current = null;
    setRoomTarget(null);
    const snap = useRoomStore.getState().snapshot;
    const code = target.kind === 'join' ? target.code : (snap?.code ?? '');
    if (code === '') {
      // A mint that never got its code: nothing to rejoin, but the relay may
      // have made the room, with the broadcast in it.
      if (!stopped && useRoomStore.getState().status !== 'error') heldRoomRef.current = '';
      return;
    }
    const sameRoom = snap !== null && snap.code.toLowerCase() === code.toLowerCase();
    const grant: RoomGrant | null =
      sameRoom && snap.creatorToken.length > 0
        ? { kind: 'creator', tokenHex: bytesToHex(snap.creatorToken) }
        : roomGrantRef.current;
    setJoinTarget({ code, grant, nickname: undefined, ours: inOwnRoomRef.current || target.kind === 'mint' });
    setRoomDraft(code);
    setRoomChoice('join');
  }, []);
  // The start under way keeps an ID the relay holds in a room, so it can only
  // go there: the room choice waits until it is live.
  const [boundToRoom, setBoundToRoom] = useState(false);
  // The room the relay has the broadcast in, as its own roster last said:
  // being in the room's view is not it (a Detach, a removal, a leave the
  // relay never heard). A room speaks only for itself, and what is held
  // belongs to one broadcast ID.
  const followHeldRoom = useCallback((broadcastId: string) => {
    const unsubscribe = useRoomStore.subscribe((s) => {
      if (!roomTargetRef.current || !s.snapshot) return;
      const listed = s.status !== 'ended' && s.snapshot.attachments.some((a) => a.broadcastId === broadcastId);
      if (listed) heldRoomRef.current = s.snapshot.code;
      else if (
        (s.status === 'joined' || s.status === 'ended') &&
        heldRoomRef.current?.toLowerCase() === s.snapshot.code.toLowerCase()
      ) {
        heldRoomRef.current = null;
      }
    });
    return () => {
      unsubscribe();
      heldRoomRef.current = null;
      setBoundToRoom(false);
    };
  }, []);
  // Whether the next start may take its old ID back. The relay may still hold
  // that ID in the last room (heldRoomRef; '' is a mint whose code never
  // came), so only a start going to the same room may.
  const idFitsRoom = () => {
    const held = heldRoomRef.current;
    if (held === null) return true;
    return held === '' ? roomChoice === 'new' : pendingRoom?.code.toLowerCase() === held.toLowerCase();
  };
  const idFitsRoomRef = useRef(idFitsRoom);
  useLayoutEffect(() => {
    idFitsRoomRef.current = idFitsRoom;
  });
  const mayReclaim = useCallback(() => {
    const fits = idFitsRoomRef.current();
    setBoundToRoom(fits && heldRoomRef.current !== null);
    return fits;
  }, []);
  // A link's name prefills the field only when no name is remembered (a
  // remembered one wins); while it is still the name in the field, the room
  // view asks before using it.
  const [linkNick] = useState(() => (loadNickname() === null ? linkNickname : null));
  const [roomLabel, setRoomLabel] = useState(() => roomReturn?.nickname ?? linkNick ?? loadNickname() ?? '');
  // Remembered as it is typed: there is no Save to press. A name typed here
  // beats the one the hop from a room brought.
  const typeName = useCallback((text: string) => {
    setRoomLabel(text);
    saveNickname(text);
    setRoomNickname(undefined);
    setJoinTarget((t) => t && { ...t, nickname: undefined });
  }, []);
  // R79 (docs/80 D14, §11.1 C3): the new room asks for voice. Offered without
  // knowing whether the relay has a bridge — the mint is the first moment it
  // could say — and a relay without one ignores the request.
  const [roomVoice, setRoomVoice] = useState(true);
  // No cameras here (docs/95 D18): a room with cameras is a call, and a call
  // starts from "Start a call".
  const [roomNote, setRoomNote] = useState<string | null>(null);
  const chooseRoom = useCallback(
    (choice: RoomChoice) => {
      setRoomNote(null);
      setRoomChoice(choice);
      if (choice !== 'join') return;
      // What the field shows is what Join holds: a live stream's field is
      // typed in without choosing.
      const typed = readDraft(roomDraft);
      setJoinTarget((t) => (t && t.code === typed?.code ? t : typed));
    },
    [roomDraft],
  );
  // Set by the own tile's Detach: the broadcast stays live and the
  // broadcaster stays in the room as a participant; no re-attach follows.
  const [ownDetached, setOwnDetached] = useState(false);

  return {
    roomReturn,
    pendingRoom,
    setJoinTarget,
    roomChoice,
    setRoomChoice: chooseRoom,
    inOwnRoom,
    setInOwnRoom,
    roomNickname,
    setRoomNickname,
    roomDraft,
    setRoomDraft,
    roomTarget,
    setRoomTarget,
    roomGrant,
    setRoomGrant,
    leaveRoomWithBroadcast,
    mayReclaim,
    followHeldRoom,
    boundToRoom,
    linkNick,
    roomLabel,
    typeName,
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
  live,
  canMint,
  broadcastId,
  resumeTokenRef,
  closeSheet,
}: {
  room: BroadcastRoomState;
  live: boolean;
  // The broadcast is live with its ID and resume token: a room can be
  // joined or minted now.
  canMint: boolean;
  broadcastId: string | null;
  resumeTokenRef: RefObject<string | null>;
  // Closes the Settings sheet: a join or create made in it is done with it.
  // The stream's own room opening by itself leaves the sheet alone.
  closeSheet: () => void;
}) {
  const {
    pendingRoom,
    setJoinTarget,
    roomChoice,
    setRoomChoice,
    inOwnRoom,
    setInOwnRoom,
    roomTarget,
    setRoomNickname,
    roomDraft,
    setRoomDraft,
    setRoomTarget,
    setRoomGrant,
    roomLabel,
    roomVoice,
    setRoomNote,
    setOwnDetached,
  } = room;
  const roomChoiceRef = useRef(roomChoice);
  useLayoutEffect(() => {
    roomChoiceRef.current = roomChoice;
  }, [roomChoice]);
  const enterRoom = useCallback((target: RoomTarget, grant: RoomGrant | null, ours = false) => {
    setRoomGrant(grant);
    setInOwnRoom(ours);
    setOwnDetached(false);
    // The next Start of a stream that joined a room opens one again.
    if (target.kind === 'join') setRoomChoice(roomChoiceRef.current === 'join' ? 'new' : roomChoiceRef.current);
    setRoomNote(null);
    setJoinTarget(null);
    setRoomDraft('');
    setRoomTarget(target);
  }, []);
  const mintRoom = useCallback((ours = false) => {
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
      ours,
    );
  }, [broadcastId, roomLabel, roomVoice, enterRoom]);
  // The live stream's "Create a room now". Pressed before the resume token is
  // here, it is the choice the token's arrival carries out.
  const newRoom = useCallback(() => {
    closeSheet();
    if (canMint) mintRoom();
    else setRoomChoice('new');
  }, [canMint, mintRoom, closeSheet]);
  // What the one field reads, as the user types. Before the stream is live
  // the code is the choice itself; a live stream joins only when told to.
  const roomDraftParsed = parseRoomLink(roomDraft);
  const roomDraftIsLink = roomDraftParsed !== null && roomDraftParsed.code !== roomDraft.trim();
  const roomDraftGrant = roomDraftParsed?.grant ? parseGrant(roomDraftParsed.grant) : null;
  const typeRoomDraft = useCallback(
    (text: string) => {
      setRoomDraft(text);
      setRoomNote(null);
      if (!live) setJoinTarget(readDraft(text));
    },
    [live],
  );
  // The live stream's "Join now".
  const joinRoomFromDraft = useCallback(() => {
    const target = readDraft(roomDraft);
    if (!target) {
      setRoomNote(ROOM_CODE_UNREADABLE);
      return;
    }
    closeSheet();
    if (canMint) {
      enterRoom({ kind: 'join', code: target.code }, target.grant);
      return;
    }
    setJoinTarget(target);
    setRoomChoice('join');
  }, [roomDraft, canMint, enterRoom, closeSheet]);
  // Start with a room to join and no code for it: says so, and holds.
  const roomReady = useCallback(() => {
    if (roomChoice !== 'join' || pendingRoom) return true;
    setRoomNote(roomDraft.trim() === '' ? ROOM_CODE_NEEDED : ROOM_CODE_UNREADABLE);
    return false;
  }, [roomChoice, pendingRoom, roomDraft]);
  // The moment the broadcast is live (ID minted, resume token in hand; both
  // arrive before onSourceStream flips the stage), the pending room joins,
  // or the stream's own room is opened. Once per broadcast: leaving the room
  // must not open another.
  const dueRef = useRef(true);
  useEffect(() => {
    if (!canMint) {
      dueRef.current = true;
      return;
    }
    if (pendingRoom) {
      dueRef.current = false;
      if (pendingRoom.nickname !== undefined) setRoomNickname(pendingRoom.nickname);
      enterRoom({ kind: 'join', code: pendingRoom.code }, pendingRoom.grant, pendingRoom.ours);
      return;
    }
    if (!dueRef.current) return;
    dueRef.current = false;
    if (roomChoice === 'new') mintRoom(true);
  }, [pendingRoom, canMint, roomChoice, enterRoom, mintRoom]);

  // The stream's own room did not open. Its last one may have been closed
  // while the stream was stopped: open a new one. A mint refused (a server
  // without rooms, or with none left) leaves the plain stream.
  const [roomNotOpened, setRoomNotOpened] = useState(false);
  const neverJoined = useRoomStore((s) => s.status === 'error' && s.snapshot === null);
  useEffect(() => {
    if (!inOwnRoom || !roomTarget || !neverJoined) return;
    // Re-targeted in this same commit: the room view has reset the store and
    // is dialling, and this render's reading is the last room's.
    if (useRoomStore.getState().status !== 'error') return;
    if (roomTarget.kind === 'join' && canMint) {
      mintRoom(true);
      return;
    }
    setInOwnRoom(false);
    setRoomTarget(null);
    setRoomNotOpened(true);
  }, [inOwnRoom, roomTarget, neverJoined, canMint, mintRoom]);
  useEffect(() => {
    if (!roomNotOpened) return;
    const t = setTimeout(() => setRoomNotOpened(false), ROOM_NOT_OPENED_MS);
    return () => clearTimeout(t);
  }, [roomNotOpened]);

  return {
    roomNotOpened,
    newRoom,
    roomDraftParsed,
    roomDraftIsLink,
    roomDraftGrant,
    typeRoomDraft,
    joinRoomFromDraft,
    roomReady,
  };
}

export type BroadcastRoomActions = ReturnType<typeof useBroadcastRoomActions>;
