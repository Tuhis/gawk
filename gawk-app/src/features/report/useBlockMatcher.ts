// R100 (docs/103 D18): the block list as the screen in hand asks about it,
// for the server this tab talks to and, in a room, that room.

import { useMemo } from 'react';
import { useTransportStore } from '../../state/transportStore';
import type { VoiceRosterEntry } from '../../transport/wire';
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
  voice: (v: Pick<VoiceRosterEntry, 'session' | 'participantId'>) => boolean;
  // Unblocks the person this participant ID or voice session names here.
  unblockPerson: (who: { participantId?: number; voiceSession?: number }) => void;
}

export function useBlockMatcher(room: string | null): BlockMatcher {
  const serverUrl = useTransportStore((s) => s.serverUrl);
  const entries = useBlockStore((s) => s.entries);
  const unblock = useBlockStore((s) => s.unblock);
  return useMemo(() => {
    const server = serverKey(serverUrl);
    const r = room?.toLowerCase() ?? null;
    return {
      server,
      host: serverHost(serverUrl),
      stream: (id) => isStreamBlocked(entries, server, id),
      person: (pid) => r !== null && r !== '' && isPersonBlocked(entries, server, r, pid),
      voice: (v) => r !== null && r !== '' && isVoiceBlocked(entries, server, r, v),
      unblockPerson: (who) => {
        if (r === null) return;
        const e = personEntry(entries, server, r, who);
        if (e) unblock(e.id);
      },
    };
  }, [serverUrl, entries, unblock, room]);
}

// The same questions outside React (the voice playout's gain).
export function blockMatcherNow(room: string | null): Pick<BlockMatcher, 'voice'> {
  const server = serverKey(useTransportStore.getState().serverUrl);
  const entries = useBlockStore.getState().entries;
  const r = room?.toLowerCase() ?? null;
  return { voice: (v) => r !== null && r !== '' && isVoiceBlocked(entries, server, r, v) };
}
