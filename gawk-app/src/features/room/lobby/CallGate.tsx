// What stands between a room link and the room (R91 CL9, docs/95 §5.10).
// The page looks at the room first, without joining it. A call (a room with
// cameras) gets the lobby; everything else goes straight to the room view,
// which asks for a name and joins as it always has:
//
//   - a room without cameras;
//   - no peek to be had: a relay built before peeks answers 404, and so does
//     an unknown code, a refused origin and a peek limit, all of which the
//     browser hides behind one failed handshake. The room view then says
//     whatever it would have said.
//
// The decision is taken on the peek's own event, once: after the lobby is
// up, a lost peek only takes the "who is here" line away.
//
// R97 (docs/100 §5.2, §5.3): the peek asks with `?ask=1`, so a call that asks
// says so. Its lobby has Ask to join, which turns the page into the knock
// (KnockFlow); a Let in hands the pass to `onAdmitted`. Whether the call
// asks follows the latest peek while the lobby is up.

import { useCallback, useRef, useState } from 'react';
import styles from './lobby.module.css';
import { Button } from '../../../ui/Button';
import { GlassPanel } from '../../../ui/GlassPanel';
import { HOME } from '../../../routing';
import { saveNickname } from '../roomPrefs';
import { CallLobby } from './CallLobby';
import { BACK_TO_START_LABEL, CALL_OVER_CARD, LOBBY_LOOKING } from './lobbyCopy';
import { isCall, lobbyHasVoice, peekAsks, useRoomPeek } from './useRoomPeek';
import { KnockFlow } from './KnockFlow';

interface Props {
  code: string;
  linkNickname?: string | null;
  // Not a call, or no peek: join as before peeks, the room view's own way.
  onDirect: () => void;
  // Join call: under this name, or as a guest (null).
  onJoin: (nickname: string | null) => void;
  // R97: let in after asking, under this name, with this pass (hex).
  onAdmitted?: (nickname: string, passHex: string) => void;
}

export function CallGate({ code, linkNickname = null, onDirect, onJoin, onAdmitted }: Props) {
  // The lobby is up: the room was seen to be a call.
  const [lobby, setLobby] = useState(false);
  const lobbyRef = useRef(false);
  const [voice, setVoice] = useState(false);
  // R97: the call asks (from the latest peek), and the name a knock is
  // asking under while it does.
  const [asks, setAsks] = useState(false);
  const [knocking, setKnocking] = useState<string | null>(null);
  const decidedRef = useRef(false);
  const onDirectRef = useRef(onDirect);
  onDirectRef.current = onDirect;

  const direct = useCallback(() => {
    if (decidedRef.current) return;
    decidedRef.current = true;
    onDirectRef.current();
  }, []);

  const view = useRoomPeek(code, {
    onPeek: (peek) => {
      if (lobbyRef.current) {
        setVoice(lobbyHasVoice(peek));
        setAsks(peekAsks(peek));
        return;
      }
      if (decidedRef.current) return;
      if (!isCall(peek)) {
        direct();
        return;
      }
      decidedRef.current = true;
      lobbyRef.current = true;
      setVoice(lobbyHasVoice(peek));
      setAsks(peekAsks(peek));
      setLobby(true);
    },
    onUnavailable: () => {
      if (!lobbyRef.current) direct();
    },
  }, true);

  if (view.status === 'ended') {
    return (
      <div className={styles.root} data-testid="call-over">
        <div className={styles.bg} aria-hidden="true" />
        <GlassPanel className={styles.ended} role="main">
          <span className={styles.brand}>gawk</span>
          <h1 className={styles.endedTitle}>{CALL_OVER_CARD.title}</h1>
          <p className={styles.endedText}>{CALL_OVER_CARD.body}</p>
          <Button className={styles.rejoin} onClick={() => (window.location.hash = HOME)}>
            {BACK_TO_START_LABEL}
          </Button>
        </GlassPanel>
      </div>
    );
  }

  if (lobby && knocking !== null) {
    return (
      <KnockFlow
        code={code}
        nickname={knocking}
        count={view.status === 'live' ? view.peek.count : null}
        onCancel={() => setKnocking(null)}
        onAdmitted={(passHex) => onAdmitted?.(knocking, passHex)}
        // Refused before it began: most likely the room no longer asks
        // (409), so join as before; a room that does ask refuses that too.
        onUnavailable={() => onJoin(knocking)}
      />
    );
  }

  if (lobby) {
    return (
      <CallLobby
        asks={asks && onAdmitted !== undefined}
        onAsk={(nickname) => {
          saveNickname(nickname);
          setKnocking(nickname);
        }}
        code={code}
        peek={view.status === 'live' ? view.peek : null}
        voice={voice}
        linkNickname={linkNickname}
        onJoin={(nickname) => {
          if (nickname !== null) saveNickname(nickname);
          onJoin(nickname);
        }}
      />
    );
  }

  return (
    <div className={styles.root} data-testid="call-gate">
      <div className={styles.bg} aria-hidden="true" />
      <GlassPanel className={styles.ended} role="status">
        <div className={styles.spinner} aria-hidden="true" />
        <p className={styles.endedText}>{LOBBY_LOOKING}</p>
      </GlassPanel>
    </div>
  );
}
