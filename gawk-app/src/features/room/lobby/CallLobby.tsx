// The lobby of a call (R91 CL9, docs/95 §5.10): what someone who opened a
// call's link sees before they are in it. Who is there (from a peek, live),
// their name, and one button.
//
// Nothing is turned on here and nothing is asked of the browser: no
// getUserMedia, no enumerateDevices. The preview is the person's initial,
// which is what the others see until a camera is on. The canvas draws a
// microphone and a camera toggle on it; they are not built (docs/95 §12):
// the browser must not ask before the person taps Unmute or Camera in the
// call (OD4), and a toggle here that only remembered a wish would look like
// a switch and be a promise.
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
import { CAMERA_NOTICE } from '../camera/cameraCopy';
import { loadNickname, sanitizeNickname } from '../roomPrefs';
import { initialOf } from '../stage/stagePeople';
import { microphoneGranted } from '../voice/useCallVoice';
import { voiceCaptureSupported } from '../voice/voiceCapture';
import { voicePlaybackSupported } from '../voice/voicePlayback';
import { loadCallMic } from '../voice/voicePrefs';
import { ServerIndicator } from '../../servers/ServerIndicator';
import {
  LOBBY_ASK_LABEL,
  LOBBY_ASK_LINE,
  LOBBY_ASK_LISTENING_NOTICE,
  LOBBY_ASK_NAME_HINT,
  LOBBY_DEVICES_HINT,
  LOBBY_JOIN_LABEL,
  LOBBY_LISTENING_NOTICE,
  LOBBY_MIC_ON_NOTICE,
  LOBBY_NAME_HINT,
  LOBBY_NAME_LABEL,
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
  const hintId = useId();
  const clean = sanitizeNickname(draft);

  // Whether joining will open the microphone at once: it was left on in the
  // last call and the browser already allows it (docs/95 D7). Asked once, on
  // arrival; the Permissions API never prompts.
  const [micWillBeOn, setMicWillBeOn] = useState(false);
  useEffect(() => {
    if (loadCallMic() !== 'on' || !voiceCaptureSupported()) return;
    let active = true;
    void microphoneGranted().then((granted) => {
      if (active && granted) setMicWillBeOn(true);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(t);
  }, [copied]);
  const copyLink = () => {
    void navigator.clipboard?.writeText(buildRoomLink(code)).then(() => setCopied(true));
  };
  const chip = <CodeChip code={code} room copyLabel="Copy link" copied={copied} onCopy={copyLink} />;

  return (
    <div className={styles.root} data-testid="call-lobby">
      <div className={styles.bg} aria-hidden="true" />
      <GlassPanel className={styles.lobby} role="main">
        <div className={styles.phoneHead}>
          <span className={styles.brand}>gawk</span>
          {chip}
        </div>

        <div className={styles.previewCol}>
          <div className={styles.preview} aria-hidden="true">
            <span className={styles.previewInitial}>{initialOf(clean === '' ? GUEST : clean)}</span>
            <span className={styles.previewName}>{clean === '' ? GUEST : clean}</span>
          </div>
          <p className={styles.hint}>{LOBBY_DEVICES_HINT}</p>
        </div>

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
                if (clean !== '') onAsk?.(clean);
                return;
              }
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
                placeholder="your name"
                maxLength={MAX_ROOM_NICKNAME_LEN}
                autoComplete="nickname"
                spellCheck={false}
                aria-describedby={hintId}
              />
              <span id={hintId} className={styles.hint}>
                {asks ? LOBBY_ASK_NAME_HINT : LOBBY_NAME_HINT}
              </span>
            </div>

            <Button type="submit" className={styles.join} disabled={asks && clean === ''}>
              {asks ? LOBBY_ASK_LABEL : LOBBY_JOIN_LABEL}
            </Button>

            <DiagnosticsBox checked={diagnostics} onChange={setDiagnostics} />
          </form>

          <div className={styles.notices}>
            {voice && voicePlaybackSupported() && (
              <span className={styles.noticeLead}>
                {micWillBeOn ? LOBBY_MIC_ON_NOTICE : asks ? LOBBY_ASK_LISTENING_NOTICE : LOBBY_LISTENING_NOTICE}
              </span>
            )}
            <span>{CAMERA_NOTICE}</span>
            <span>
              <a href="#/terms">Terms of use</a>
            </span>
          </div>
        </section>
      </GlassPanel>
      <ServerIndicator />
    </div>
  );
}
