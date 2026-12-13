import { useCallback, useState, type RefObject } from 'react';
import { loadNickname, sanitizeNickname, saveNickname } from './roomPrefs';
import type { RoomCommands } from './useRoomSession';

// The nickname, asked once before the first dial and remembered — or
// handed in by the hop from a room (presetNickname), which never asks. A
// remembered name wins over a link's; with none, the link's name only
// prefills the prompt, so nobody joins under a forwarded link's name
// unasked.
export function useRoomNickname({
  presetNickname,
  linkNickname,
  commandsRef,
}: {
  presetNickname: string | null | undefined;
  linkNickname: string | null | undefined;
  commandsRef: RefObject<RoomCommands | null>;
}) {
  const [nickname, setNicknameState] = useState<string | null>(() => {
    if (presetNickname !== undefined) return presetNickname && sanitizeNickname(presetNickname);
    return loadNickname();
  });
  const [linkPrefill] = useState(() => (presetNickname === undefined && nickname === null ? linkNickname : null));
  const [guest, setGuest] = useState(presetNickname === null);
  const [editingNick, setEditingNick] = useState(false);
  const ready = nickname !== null || guest;

  // The first prompt's answer, before any dial: nothing to tell the relay.
  const chooseNickname = useCallback((n: string) => {
    saveNickname(n);
    setNicknameState(n);
  }, []);
  const skipNickname = useCallback(() => setGuest(true), []);
  // A rename (the prompt's edit form, the panel). The session is read
  // through its ref: it is created after the nickname it dials with.
  const submitNickname = useCallback(
    (n: string) => {
      saveNickname(n);
      setNicknameState(n);
      setGuest(false);
      setEditingNick(false);
      // Before the first state this updates the pending hello instead.
      commandsRef.current?.setNickname(n);
    },
    [commandsRef],
  );

  return {
    nickname,
    linkPrefill,
    guest,
    ready,
    editingNick,
    setEditingNick,
    chooseNickname,
    skipNickname,
    submitNickname,
  };
}
