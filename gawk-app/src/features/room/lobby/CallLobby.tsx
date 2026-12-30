// The lobby of a call (R91 CL9, docs/95 §5.10): what someone who opened a
// call's link sees before they are in it. Who is there (from a peek, live),
// their name, and one button.
//
// R98 (docs/101, revising docs/95 CL9): the preview carries a microphone and
// a camera toggle (LobbyPreview.tsx). The browser is asked only from a tap on
// one; what was on when the last call was left comes back by itself where the
// browser already allows it. Join lets go of both, remembers them as the
// call's last state and leaves the call a word to open them again
// (lobbyIntent.ts). Without a tap, and with nothing left on, nothing is asked
// of the browser: no getUserMedia, no enumerateDevices.
//
// R93 (docs/97 D2, OD1): the diagnostics box is one quiet line under Join
// call, ticked the first time and prefilled from the remembered answer after
// that. Join saves the answer, ticked or not.
//
// R97 (docs/100 §5.2, OD5, OD6; canvas board 3): in a call that asks, the
// lobby says who is there by count only, adds one line, needs a name (the
// people inside decide on it) and has one button, Ask to join, disabled
// while the name is empty. It opens the knock; nothing joins from here.

import { useEffect, useId, useState } from 'react';
import styles from './lobby.module.css';
import { Button } from '../../../ui/Button';
import { CodeChip } from '../../../ui/Chips';
import { GlassPanel } from '../../../ui/GlassPanel';
import { buildRoomLink } from '../../../lib/shareLink';
import { MAX_ROOM_NICKNAME_LEN, type RoomPeek } from '../../../transport/wire';
import { loadNickname, sanitizeNickname } from '../roomPrefs';
import { LobbyPreview } from './LobbyPreview';
import { handOffLobbyDevices, useLobbyDevices } from './useLobbyDevices';
import { ServerIndicator } from '../../servers/ServerIndicator';
import {
  LOBBY_ASK_LABEL,
  LOBBY_ASK_LINE,
  LOBBY_ASK_NAME_PLACEHOLDER,
  LOBBY_JOIN_LABEL,
  LOBBY_NAME_LABEL,
  LOBBY_NAME_PLACEHOLDER,
  LOBBY_TITLE,
  whoIsHere,
} from './lobbyCopy';
import { PeopleLine } from './PeopleLine';
import { DiagnosticsBox } from './DiagnosticsBox';
import { loadCallDiagnostics, saveCallDiagnostics } from '../telemetryConsent';

interface Props {
  code: string;
  // The room as the peek last showed it, or null once the peek is gone: the
  // lobby stays, without the line about who is there.
  peek: RoomPeek | null;
  // Whether the room had voice when it was last seen.
  voice: boolean;
  // A `?nick=` link's name: prefills the field when no name is remembered.
  linkNickname?: string | null;
  // Join: the name to join under, or null to join as a guest.
  onJoin: (nickname: string | null) => void;
  // R97: the call asks before people join. The button is Ask to join, and
  // `onAsk` gets the (required) name in place of onJoin.
  asks?: boolean;
  onAsk?: (nickname: string) => void;
}

const GUEST = 'Guest';

export function CallLobby({ code, peek, voice, linkNickname = null, onJoin, asks = false, onAsk }: Props) {
  const [draft, setDraft] = useState(() => loadNickname() ?? linkNickname ?? '');
  const [copied, setCopied] = useState(false);
  const [diagnostics, setDiagnostics] = useState(() => loadCallDiagnostics() !== false);
  const fieldId = useId();
  const clean = sanitizeNickname(draft);

  const devices = useLobbyDevices({ voice });

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(t);
  }, [copied]);
  const copyLink = () => {
    void navigator.clipboard?.writeText(buildRoomLink(code)).then(() => setCopied(true));
  };
  const chip = <CodeChip code={code} kind="Room" copyLabel="Copy link" copied={copied} onCopy={copyLink} />;

  return (
    <div className={styles.root} data-testid="call-lobby">
      <div className={styles.bg} aria-hidden="true" />
      <GlassPanel className={styles.lobby} role="main">
        <div className={styles.phoneHead}>
          <span className={styles.brand}>gawk</span>
          {chip}
        </div>

        <LobbyPreview name={clean === '' ? GUEST : clean} handle={devices} />

        <section className={styles.side}>
          <div className={styles.head}>
            <span className={styles.codeSlot}>{chip}</span>
            <h1 className={styles.title}>{LOBBY_TITLE}</h1>
            {peek !== null && <PeopleLine names={asks ? [] : peek.names} text={whoIsHere(asks ? { count: peek.count, names: [] } : peek)} />}
            {asks && <p className={styles.askLead}>{LOBBY_ASK_LINE}</p>}
          </div>

          <form
            className={styles.form}
            onSubmit={(e) => {
              e.preventDefault();
              saveCallDiagnostics(diagnostics);
              if (asks) {
                if (clean === '') return;
                handOffLobbyDevices(devices, code);
                onAsk?.(clean);
                return;
              }
              handOffLobbyDevices(devices, code);
              onJoin(clean === '' ? null : clean);
            }}
          >
            <div className={styles.nameField}>
              <label className={styles.nameLabel} htmlFor={fieldId}>
                {LOBBY_NAME_LABEL}
              </label>
              <input
                id={fieldId}
                className={styles.nameInput}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={asks ? LOBBY_ASK_NAME_PLACEHOLDER : LOBBY_NAME_PLACEHOLDER}
                maxLength={MAX_ROOM_NICKNAME_LEN}
                autoComplete="nickname"
                spellCheck={false}
              />
            </div>

            <Button type="submit" className={styles.join} disabled={asks && clean === ''}>
              {asks ? LOBBY_ASK_LABEL : LOBBY_JOIN_LABEL}
            </Button>

            <DiagnosticsBox checked={diagnostics} onChange={setDiagnostics} />
          </form>

          <p className={styles.notices}>
            <a href="#/terms">Terms of use</a>
          </p>
        </section>
      </GlassPanel>
      <ServerIndicator />
    </div>
  );
}
