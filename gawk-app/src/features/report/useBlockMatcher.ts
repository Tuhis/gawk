// R100 (docs/103 D18): the block list as the screen in hand asks about it,
// for the server this tab talks to and, in a room, that room. A person
// matches by their ID and the nickname they show now, read from the room's
// snapshot (blockStore: IDs are reused), or by owning a stream or camera
// whose broadcast ID a person block saw (OD15, as on iOS and Android).

import { useMemo } from 'react';
import { cameraOf, useRoomStore, type RoomStoreState } from '../../state/roomStore';
import { homeServerUrl, useTransportStore } from '../../state/transportStore';
import type { RoomCamera, RoomState, RoomStreamOwner, VoiceRosterEntry } from '../../transport/wire';
import {
  isPersonBlocked,
  isStreamBlocked,
  isVoiceBlocked,
  ownedBlock,
  personEntry,
  serverHost,
  serverKey,
  useBlockStore,
} from './blockStore';

export interface BlockMatcher {
  server: string;
  host: string;
  stream: (broadcastId: string) => boolean;
  person: (participantId: number) => boolean;
  // name is the Mumble name.
  voice: (v: Pick<VoiceRosterEntry, 'session' | 'participantId' | 'name'>) => boolean;
  // Unblocks the person this participant ID or voice session names here.
  unblockPerson: (who: Who) => void;
}

type BlockEntries = Parameters<typeof isPersonBlocked>[0];

type Who = { participantId?: number; voiceSession?: number };

interface Matcher extends Pick<BlockMatcher, 'person' | 'voice'> {
  entryFor: (who: Who, voiceRoster: RoomStoreState['voiceRoster']) => ReturnType<typeof personEntry>;
}

// The nickname participant pid shows in room r now; null when the snapshot
// is another room's or they aren't in it.
function nicknameIn(snapshot: RoomState | null, r: string, pid: number): string | null {
  if (!snapshot || snapshot.code.toLowerCase() !== r) return null;
  return snapshot.participants.find((p) => p.id === pid)?.nickname ?? null;
}

// What the room's rosters say a participant owns: their streams and camera.
interface Owned {
  owners: readonly RoomStreamOwner[];
  cameraRoster: RoomCamera[] | null;
}

function ownedIds({ owners, cameraRoster }: Owned, pid: number): string[] {
  const ids = owners.filter((o) => o.participantId === pid).map((o) => o.broadcastId);
  const cam = cameraOf(cameraRoster, pid)?.broadcastId;
  if (cam) ids.push(cam);
  return ids;
}

function matcher(
  entries: BlockEntries,
  server: string,
  room: string | null,
  snapshot: RoomState | null,
  owned: Owned,
): Matcher {
  const r = room?.toLowerCase() ?? '';
  const nick = (pid: number) => (r === '' ? null : nicknameIn(snapshot, r, pid));
  const byOwnership = (pid: number) => (r === '' ? null : ownedBlock(entries, server, ownedIds(owned, pid)));
  const person = (pid: number) => {
    const n = nick(pid);
    return (n !== null && isPersonBlocked(entries, server, r, pid, n)) || byOwnership(pid) !== null;
  };
  return {
    person,
    voice: (v) => {
      if (r === '') return false;
      if (v.participantId !== 0) return person(v.participantId);
      return isVoiceBlocked(entries, server, r, v);
    },
    entryFor: (who, voiceRoster) => {
      if (r === '') return null;
      if (who.participantId !== undefined) {
        const n = nick(who.participantId);
        const byName = n === null ? null : personEntry(entries, server, r, { participantId: who.participantId, name: n });
        return byName ?? byOwnership(who.participantId);
      }
      const name = voiceRoster?.find((v) => v.session === who.voiceSession)?.name;
      return name === undefined ? null : personEntry(entries, server, r, { voiceSession: who.voiceSession, name });
    },
  };
}

export function useBlockMatcher(room: string | null): BlockMatcher {
  // Home's, even on a party's local relay (R74): blocks outlive it.
  const serverUrl = useTransportStore(homeServerUrl);
  const entries = useBlockStore((s) => s.entries);
  const unblock = useBlockStore((s) => s.unblock);
  const snapshot = useRoomStore((s) => s.snapshot);
  const voiceRoster = useRoomStore((s) => s.voiceRoster);
  const owners = useRoomStore((s) => s.streamOwners);
  const cameraRoster = useRoomStore((s) => s.cameraRoster);
  return useMemo(() => {
    const server = serverKey(serverUrl);
    const m = matcher(entries, server, room, snapshot, { owners, cameraRoster });
    return {
      server,
      host: serverHost(serverUrl),
      stream: (id) => isStreamBlocked(entries, server, id),
      person: m.person,
      voice: m.voice,
      unblockPerson: (who) => {
        const e = m.entryFor(who, voiceRoster);
        if (e) unblock(e.id);
      },
    };
  }, [serverUrl, entries, unblock, room, snapshot, voiceRoster, owners, cameraRoster]);
}

// The same questions outside React (the voice playout's gain).
export function blockMatcherNow(room: string | null): Pick<BlockMatcher, 'voice'> {
  const server = serverKey(homeServerUrl(useTransportStore.getState()));
  const entries = useBlockStore.getState().entries;
  const st = useRoomStore.getState();
  const owned = { owners: st.streamOwners, cameraRoster: st.cameraRoster };
  return { voice: matcher(entries, server, room, st.snapshot, owned).voice };
}
