// R100 (docs/103 D18): the block list as the screen in hand asks about it,
// for the server this tab talks to and, in a room, that room. A person
// matches by their ID and the nickname they show now, read from the room's
// snapshot (blockStore: IDs are reused).

import { useMemo } from 'react';
import { useRoomStore, type RoomStoreState } from '../../state/roomStore';
import { homeServerUrl, useTransportStore } from '../../state/transportStore';
import type { RoomState, VoiceRosterEntry } from '../../transport/wire';
import {
  isPersonBlocked,
  isStreamBlocked,
  isVoiceBlocked,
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

function matcher(
  entries: BlockEntries,
  server: string,
  room: string | null,
  snapshot: RoomState | null,
): Matcher {
  const r = room?.toLowerCase() ?? '';
  const nick = (pid: number) => (r === '' ? null : nicknameIn(snapshot, r, pid));
  return {
    person: (pid) => {
      const n = nick(pid);
      return n !== null && isPersonBlocked(entries, server, r, pid, n);
    },
    voice: (v) => {
      if (r === '') return false;
      return isVoiceBlocked(entries, server, r, v, v.participantId !== 0 ? (nick(v.participantId) ?? undefined) : undefined);
    },
    entryFor: (who, voiceRoster) => {
      if (r === '') return null;
      if (who.participantId !== undefined) {
        const n = nick(who.participantId);
        return n === null ? null : personEntry(entries, server, r, { participantId: who.participantId, name: n });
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
  return useMemo(() => {
    const server = serverKey(serverUrl);
    const m = matcher(entries, server, room, snapshot);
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
  }, [serverUrl, entries, unblock, room, snapshot, voiceRoster]);
}

// The same questions outside React (the voice playout's gain).
export function blockMatcherNow(room: string | null): Pick<BlockMatcher, 'voice'> {
  const server = serverKey(homeServerUrl(useTransportStore.getState()));
  const entries = useBlockStore.getState().entries;
  return { voice: matcher(entries, server, room, useRoomStore.getState().snapshot).voice };
}
