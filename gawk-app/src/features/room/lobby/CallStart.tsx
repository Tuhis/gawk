// The start card of a call (R93, docs/97 OD3, D2; canvas board 2): what
// #/call shows before the room is minted. Until R93 the route minted at once
// when a name was remembered, so there was no moment to ask about
// diagnostics; this is that moment, built like the lobby (CallLobby.tsx):
// the person's initial, their name, the box and one button.
//
// Nothing is minted here, and nothing is asked of the browser but from a tap
// on the preview's toggles (R98, docs/101; LobbyPreview.tsx). Start call saves
// the diagnostics answer, ticked or not, and hands the name on; CallStarter
// saves the name and goes on exactly as before (the publish secret where the
// server wants one, then the mint).
//
// R97 (docs/100 §5.1, OD1, D15): where the deployment offers Ask to join
// (`askToJoin` in config.js), one box under the name field, "Ask before
// people join": unticked until ticked once on this device, saved on submit.
// Ticked, the mint carries `ask=1`.

import { useId, useState } from 'react';
import styles from './lobby.module.css';
import { Button } from '../../../ui/Button';
import { GlassPanel } from '../../../ui/GlassPanel';
import { MAX_ROOM_NICKNAME_LEN } from '../../../transport/wire';
import { loadNickname, sanitizeNickname } from '../roomPrefs';
import { LobbyPreview } from './LobbyPreview';
import { handOffLobbyDevices, useLobbyDevices } from './useLobbyDevices';
import { loadCallDiagnostics, saveCallDiagnostics } from '../telemetryConsent';
import { ServerIndicator } from '../../servers/ServerIndicator';
import { askToJoinEnabled } from '../../../config';
import { DiagnosticsBox } from './DiagnosticsBox';
import { AskBox } from './AskBox';
import { loadCallAsk, saveCallAsk } from './askPrefs';
import { LOBBY_NAME_LABEL, LOBBY_NAME_PLACEHOLDER, START_LABEL, START_LINE, START_TITLE } from './lobbyCopy';

interface Props {
  // Start call: the name to start under, or null to start as a guest, and
  // whether the call asks before people join (always false where the
  // deployment does not offer it).
  onStart: (nickname: string | null, ask: boolean) => void;
}

const GUEST = 'Guest';

export function CallStart({ onStart }: Props) {
  const [draft, setDraft] = useState(() => loadNickname() ?? '');
  const [diagnostics, setDiagnostics] = useState(() => loadCallDiagnostics() !== false);
  const [askOffered] = useState(askToJoinEnabled);
  const [ask, setAsk] = useState(() => askOffered && loadCallAsk());
  const fieldId = useId();
  const clean = sanitizeNickname(draft);
  const brand = <span className={styles.brand}>gawk</span>;
  // A call is minted with voice (docs/95 D1), so the microphone is offered.
  const devices = useLobbyDevices({ voice: true });

  return (
    <div className={styles.root} data-testid="call-start">
      <div className={styles.bg} aria-hidden="true" />
      <GlassPanel className={styles.lobby} role="main">
        <div className={styles.phoneHead}>{brand}</div>

        <LobbyPreview name={clean === '' ? GUEST : clean} handle={devices} />

        <section className={styles.side}>
          <div className={styles.head}>
            <span className={styles.codeSlot}>{brand}</span>
            <h1 className={styles.title}>{START_TITLE}</h1>
            <p className={styles.lead}>{START_LINE}</p>
          </div>

          <form
            className={styles.form}
            onSubmit={(e) => {
              e.preventDefault();
              saveCallDiagnostics(diagnostics);
              if (askOffered) saveCallAsk(ask);
              handOffLobbyDevices(devices, null);
              onStart(clean === '' ? null : clean, askOffered && ask);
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
                placeholder={LOBBY_NAME_PLACEHOLDER}
                maxLength={MAX_ROOM_NICKNAME_LEN}
                autoComplete="nickname"
                spellCheck={false}
              />
            </div>

            {askOffered && <AskBox checked={ask} onChange={setAsk} />}

            <Button type="submit" className={styles.join}>
              {START_LABEL}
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
