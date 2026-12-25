// Starting a call (R91, docs/95 D5, §5.4): the route #/call. A call is a
// room minted without a broadcast (`/room/new?call=1`), so this is the room
// view with a call target and nothing else: the nickname prompt is the room
// view's own, and the publish secret is asked first only where the server
// calls for one (a call's participants publish cameras, D3 b), with the
// broadcaster's own modal and the per-server stored secret.
//
// Once the relay answers, the address becomes the room's own link by
// history.replaceState: no hashchange fires, so App keeps this component and
// the creator's session lives on. The creator token goes to the tab's grant
// stash at the same moment, so a reload of the tab (now #/room/<code>) is
// still the creator.
//
// R93 (docs/97 OD3): the start card (lobby/CallStart.tsx) comes first: the
// name and the diagnostics box, then Start call. Only then is the target
// built (or the publish secret asked for), so nothing is minted before the
// person has answered. The room view takes the name as given and does not
// ask again.

import { useEffect, useState } from 'react';
import styles from './room.module.css';
import { RoomScreen, RoomView } from './RoomScreen';
import { CallEnded } from './lobby/CallEnded';
import { CallStart } from './lobby/CallStart';
import { saveNickname } from './roomPrefs';
import { useRoomStartHold } from './useRoomStartHold';
import { stashGrant } from './grantHandoff';
import { CALL_SECRET_NOTE, START_CALL_LABEL } from './roomCopy';
import { needsSecret } from './screen/useRoomScreenShare';
import { PublishSecretModal } from '../broadcaster/PublishPrompts';
import { relayQuerySuffix } from '../../lib/shareLink';
import { HOME } from '../../routing';
import { clearLobbyIntent } from './lobby/lobbyIntent';
import { useRoomStore } from '../../state/roomStore';
import { useTransportStore } from '../../state/transportStore';
import { bytesToHex } from '../../transport/connection';
import type { RoomTarget } from '../../transport/room-session';

// `ask`: the start card's "Ask before people join" (R97, docs/100 §5.1).
function callTarget(ask: boolean): RoomTarget {
  const secret = useTransportStore.getState().publishSecret;
  const base: RoomTarget = secret !== '' ? { kind: 'call', publishSecret: secret } : { kind: 'call' };
  return ask ? { ...base, ask: true } : base;
}

export function CallStarter() {
  // The start card's answer, null while the card is up: the name to start
  // under, or a null nickname for a guest.
  const [started, setStarted] = useState<{ nickname: string | null; ask: boolean } | null>(null);
  // Decided once, on Start call: the target is a dial input, and a new
  // object would be a second mint.
  const [target, setTarget] = useState<RoomTarget | null>(null);
  const [secretDraft, setSecretDraft] = useState(() => useTransportStore.getState().publishSecret);

  useRoomStartHold();

  // The call's first room state: the one event that names the room. Read
  // from the store's own change, never from a render.
  useEffect(() => {
    let done = false;
    return useRoomStore.subscribe((s) => {
      if (done || s.status !== 'joined' || s.snapshot === null) return;
      done = true;
      const { code, creatorToken } = s.snapshot;
      if (creatorToken.length > 0) stashGrant(code, { kind: 'creator', tokenHex: bytesToHex(creatorToken) });
      const hash = `#/room/${encodeURIComponent(code)}${relayQuerySuffix()}`;
      try {
        window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}${hash}`);
      } catch {
        // A history API that refuses (a sandboxed frame) leaves #/call in the
        // address bar; the call itself is unaffected.
      }
    });
  }, []);

  // The start card's word on the microphone and camera (docs/101 D3) is for
  // the call this starts. Leaving without it (Cancel on the secret, a failed
  // mint, any other way off the route) must not leave it for another room
  // (review of #990). A call that joined took it already.
  useEffect(() => () => clearLobbyIntent(), []);

  // R91 CL9 (docs/95 §5.10): the person who started the call left it. The
  // after-call screen, and from Rejoin the room's own route component: this
  // tab holds the creator grant, so that joins directly, as the creator.
  const [left, setLeft] = useState<{ code: string; rejoined: boolean } | null>(null);
  if (left !== null) {
    return left.rejoined ? (
      <RoomScreen key={left.code} code={left.code} />
    ) : (
      <CallEnded code={left.code} onRejoin={() => setLeft({ code: left.code, rejoined: true })} />
    );
  }

  if (started === null) {
    return (
      <CallStart
        onStart={(nickname, ask) => {
          if (nickname !== null) saveNickname(nickname);
          setStarted({ nickname, ask });
          if (!needsSecret()) setTarget(callTarget(ask));
        }}
      />
    );
  }

  if (target === null) {
    return (
      <div className={styles.root}>
        <PublishSecretModal
          note={CALL_SECRET_NOTE}
          draft={secretDraft}
          onDraftChange={setSecretDraft}
          submitLabel={START_CALL_LABEL}
          onCancel={() => (window.location.hash = HOME)}
          onSubmit={() => {
            useTransportStore.getState().setPublishSecret(secretDraft.trim());
            setTarget(callTarget(started.ask));
          }}
        />
      </div>
    );
  }
  return (
    <RoomView
      target={target}
      presetNickname={started.nickname}
      onLeftCall={(code) => setLeft({ code, rejoined: false })}
      onStartStreaming={() => (window.location.hash = `#/broadcast${relayQuerySuffix()}`)}
    />
  );
}
