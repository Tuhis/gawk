// R97 AJ7 (docs/100 §5.4, D5, D16): Ask to join as the people inside see it.
// The room view's one hook for it: the waiting list as this page shows it,
// the commands each button sends, the chime, the hidden tab's title and the
// line that says who answered.
//
// - A knock answered from here leaves the list at once (the relay's next
//   queue agrees). If someone was quicker the relay answers Gone, which is
//   quiet: the knock is already gone from the list. Any other refusal puts
//   the list back as the relay last sent it and is the room's toast.
// - The chime plays once per knock ID, the first time the ID is seen, through
//   the room's audio context, and not while Deafened.
// - The tab's title says who waits only while the tab is hidden.

import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react';
import { useRoomStore } from '../../../state/roomStore';
import { ROOM_COMMAND_ADMIT, ROOM_COMMAND_DECLINE, ROOM_REJECT_GONE, type RoomKnockEntry } from '../../../transport/wire';
import type { RoomCommands } from '../useRoomSession';
import type { RoomAudioMixer } from '../roomAudio';
import { useVoiceStore } from '../voice/voiceStore';
import { ANSWER_BY_YOU, knockAnswerLine, knockTabTitle } from '../roomCopy';
import { newKnockIds, playKnockChime } from './knockChime';

// How long the answer line stays under the list.
export const ANSWER_LINE_MS = 5000;

const NONE: RoomKnockEntry[] = [];

export interface Admission {
  // Ask to join is known for this room (an AskToJoin event arrived).
  known: boolean;
  on: boolean;
  keeper: boolean;
  // Who waits, as this page shows it (answered-from-here knocks left out).
  knocks: RoomKnockEntry[];
  knocksAt: number;
  answerLine: string | null;
  letIn: (knockId: number) => void;
  decline: (knockId: number) => void;
  letEveryoneIn: () => void;
  setAsk: (on: boolean) => void;
  // A CommandRejected for Admit or Decline: true when handled here (Gone),
  // false when the room should say it.
  onRejected: (command: number, reason: number) => boolean;
}

interface Options {
  commandsRef: RefObject<RoomCommands | null>;
  mixerRef: RefObject<RoomAudioMixer | null>;
}

function chimeContext(mixer: RoomAudioMixer | null): AudioContext | null {
  try {
    return mixer?.context() ?? null;
  } catch {
    return null;
  }
}

function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

export function useAdmission({ commandsRef, mixerRef }: Options): Admission {
  const ask = useRoomStore((s) => s.askToJoin);
  const queue = useRoomStore((s) => s.knocks);
  const knocksAt = useRoomStore((s) => s.knocksAt);
  const lastAnswer = useRoomStore((s) => s.lastKnockAnswer);
  const snapshot = useRoomStore((s) => s.snapshot);

  // Knock IDs answered from this page and not yet gone from the queue. An ID
  // that leaves the queue leaves this set too: knock IDs are the home pod's
  // and start again from 1 after a re-home, so a stale one would hide a new
  // knocker (review of #965, finding 7).
  const [answered, setAnswered] = useState<ReadonlySet<number>>(() => new Set());
  useEffect(() => {
    setAnswered((prev) => {
      if (prev.size === 0) return prev;
      const ids = new Set(queue.map((k) => k.knockId));
      const kept = [...prev].filter((id) => ids.has(id));
      return kept.length === prev.size ? prev : new Set(kept);
    });
  }, [queue]);
  const knocks = useMemo(
    () => (answered.size === 0 ? queue : queue.filter((k) => !answered.has(k.knockId))),
    [queue, answered],
  );

  const letIn = useCallback(
    (knockId: number) => {
      if (!commandsRef.current?.admit(knockId)) return;
      setAnswered((prev) => new Set(prev).add(knockId));
    },
    [commandsRef],
  );
  const decline = useCallback(
    (knockId: number) => {
      if (!commandsRef.current?.decline(knockId)) return;
      setAnswered((prev) => new Set(prev).add(knockId));
    },
    [commandsRef],
  );
  const letEveryoneIn = useCallback(() => {
    if (!commandsRef.current?.admit(0)) return;
    const ids = useRoomStore.getState().knocks.map((k) => k.knockId);
    setAnswered((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
  }, [commandsRef]);
  const setAsk = useCallback((on: boolean) => void commandsRef.current?.setAskToJoin(on), [commandsRef]);
  const onRejected = useCallback((command: number, reason: number) => {
    if (command !== ROOM_COMMAND_ADMIT && command !== ROOM_COMMAND_DECLINE) return false;
    if (reason === ROOM_REJECT_GONE) return true;
    setAnswered(new Set());
    return false;
  }, []);

  // The chime: on the store's own change, once per knock ID.
  useEffect(() => {
    // Keyed by ID and name: a RoomState clears the list and the same knock
    // comes back without a chime (D16), but after a re-home the new home
    // numbers from 1 again and someone else's knock 1 must chime.
    const key = (k: RoomKnockEntry) => `${k.knockId}\u0000${k.nickname}`;
    const seen = new Set<string>(useRoomStore.getState().knocks.map(key));
    return useRoomStore.subscribe((s, prev) => {
      if (s.knocks === prev.knocks) return;
      const fresh = newKnockIds(seen, s.knocks.map(key));
      if (fresh.length === 0) return;
      const v = useVoiceStore.getState();
      if (v.selfDeafened || v.serverDeafened) return;
      playKnockChime(chimeContext(mixerRef.current));
    });
  }, [mixerRef]);

  // The hidden tab's title: "(1) Mikko wants to join".
  const names = knocks.map((k) => k.nickname).join('\n');
  useEffect(() => {
    if (typeof document === 'undefined' || names === '') return;
    const list = names.split('\n');
    let before: string | null = null;
    const apply = () => {
      if (pageHidden()) {
        if (before === null) before = document.title;
        document.title = knockTabTitle(list);
      } else if (before !== null) {
        document.title = before;
        before = null;
      }
    };
    apply();
    document.addEventListener('visibilitychange', apply);
    return () => {
      document.removeEventListener('visibilitychange', apply);
      if (before !== null) document.title = before;
    };
  }, [names]);

  // Who answered, for a few seconds.
  const [answerLine, setAnswerLine] = useState<string | null>(null);
  const yourId = snapshot?.yourId ?? 0;
  const participants = snapshot?.participants;
  useEffect(() => {
    if (lastAnswer === null) return;
    const by =
      lastAnswer.by === 0
        ? ''
        : lastAnswer.by === yourId
          ? ANSWER_BY_YOU
          : (participants?.find((p) => p.id === lastAnswer.by)?.nickname ?? '');
    const line = knockAnswerLine(by, lastAnswer.name, lastAnswer.outcome);
    setAnswerLine(line);
    if (line === null) return;
    const t = setTimeout(() => setAnswerLine(null), ANSWER_LINE_MS);
    return () => clearTimeout(t);
    // Keyed on the answer alone: a roster change must not show it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastAnswer]);

  return {
    known: ask !== null,
    on: ask?.on ?? false,
    keeper: ask?.keeper ?? false,
    knocks: ask === null && knocks.length === 0 ? NONE : knocks,
    knocksAt,
    answerLine,
    letIn,
    decline,
    letEveryoneIn,
    setAsk,
    onRejected,
  };
}
