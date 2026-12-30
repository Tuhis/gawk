import { useEffect, useState } from 'react';
import styles from './landing.module.css';
import { CodeInput } from './CodeInput';
import { CODE_HINT_BAD_LINK, CODE_HINT_UNUSABLE, LANDING_TAGLINE } from './landingCopy';
import { Button } from '../../ui/Button';
import { GlassPanel } from '../../ui/GlassPanel';
import { isValidBroadcastId } from '../../lib/broadcastId';
import { SITE_DOWNLOAD_URL, SITE_URL, SOURCE_URL, getOperatorContact, startCallsEnabled } from '../../config';
import { ContactLink } from '../report/Contact';
import { useBlockStore } from '../report/blockStore';
import { BLOCKED_PAGE_TITLE, CONTACT_LABEL } from '../report/reportCopy';
import { JOIN_WITH_CODE_HEADING, START_CALL_LABEL } from '../room/roomCopy';
import { parseRoute } from '../../routing';
import { CameraIcon, ScreenIcon } from '../../ui/Icons';
import { ServerChip } from '../servers/ServerChip';
import { relayQuerySuffix } from '../../lib/shareLink';
import { useTransportStore } from '../../state/transportStore';
import { Toast } from '../../ui/Toast';
import { clearLeftNote, peekLeftNote } from '../../lib/leftNote';

// How long the rejoin offer stays (mobile review F8).
const LEFT_NOTE_MS = 8000;

// R74 (docs/76 §6.1 item 5): keep a link-named server (a standalone PoP's
// join link carries its LAN address and pinned hashes) and make it the
// selection, so the next visit needs no link. The resolved hashes are the
// link's (or any typed for this session).
function saveAndUseOverride(): void {
  const store = useTransportStore.getState();
  if (store.sessionOverrideUrl === null || store.resolvedEntryId !== null) return;
  const id = store.addServer({
    label: '',
    url: store.sessionOverrideUrl,
    publishSecret: store.overridePublishSecret,
    certHashes: store.certHashes,
  });
  if (id !== null) useTransportStore.getState().selectServer(id);
}

// The `#/…` of a pasted view, room or join link, or null. The host is not
// checked: the apps and a PoP hand out links on other origins, and a link off
// this deployment's relay names its own (`?relay=`).
function linkHash(text: string): string | null {
  const hash = /#\/\S+/.exec(text)?.[0];
  if (hash === undefined) return null;
  const { view } = parseRoute(hash);
  return view === 'viewer' || view === 'room' || view === 'join' ? hash : null;
}

// The front door. It says what gawk is, then takes a code; starting a stream,
// and a call where the deployment offers them, are buttons
// under it (UX review 2026-12-29, which reverses the quiet links of docs/95
// OD1). A friend handed a #/view/<id> link never sees this page.
export function LandingPage() {
  const contact = getOperatorContact();
  const anyBlocked = useBlockStore((s) => s.entries.length > 0);
  const [code, setCode] = useState('');
  const [codeHint, setCodeHint] = useState('');
  const valid = isValidBroadcastId(code);
  // An unsaved link override (`#/?relay=…`): offer to keep it. Saved or
  // matching a saved entry, there is nothing to offer.
  const unsavedOverride = useTransportStore((s) => s.sessionOverrideUrl !== null && s.resolvedEntryId === null);
  const relayLinkNote = useTransportStore((s) => s.relayLinkNote);
  // Mobile review F8: a stage's Leave landed here; offer the way back.
  const [leftNote, setLeftNote] = useState(peekLeftNote);
  useEffect(() => {
    clearLeftNote();
    const t = setTimeout(() => setLeftNote(null), LEFT_NOTE_MS);
    return () => clearTimeout(t);
  }, []);

  // A typed code may name a room or a broadcast; the #/join/ resolver asks
  // the relay and lands on whichever it is. A room is still made from a
  // running broadcast; the one thing started here without one is a call
  // (docs/95 D2), and only where config.js says the relay allows it (D4).
  const [calls] = useState(startCallsEnabled);
  const join = (id: string = code) => {
    // The hops carry a link-named server on (the override is route-scoped).
    if (isValidBroadcastId(id)) window.location.hash = `#/join/${id}${relayQuerySuffix()}`;
  };

  return (
    <div className={styles.root}>
      <div className={styles.bg} aria-hidden="true" />
      <header className={styles.hero}>
        <div className={styles.brand}>
          <img className={styles.bolt} src="/favicon.svg" alt="" />
          gawk
        </div>
        <p className={styles.tagline}>{LANDING_TAGLINE}</p>
      </header>
      <GlassPanel className={styles.card}>
        <h1 className={styles.prompt}>{JOIN_WITH_CODE_HEADING}</h1>

        <CodeInput
          value={code}
          onChange={(next) => {
            setCode(next);
            setCodeHint('');
          }}
          onLink={(text) => {
            const hash = linkHash(text);
            if (hash !== null) window.location.hash = hash;
            else setCodeHint(CODE_HINT_BAD_LINK);
          }}
          onUnusable={() => setCodeHint(CODE_HINT_UNUSABLE)}
          onComplete={(id) => join(id)}
          onEnter={() => join()}
          autoFocus
        />
        <p className={styles.codeHint} aria-live="polite" data-testid="code-hint">
          {codeHint}
        </p>

        {/* One bright button at a time, and always one that can be pressed:
            Start a stream until the code is complete, then Join. */}
        <Button className={styles.join} variant={valid ? 'primary' : 'secondary'} disabled={!valid} onClick={() => join()}>
          Join
        </Button>

        <div className={styles.divider}>
          <span>or</span>
        </div>

        <div className={styles.startRow}>
          <Button
            variant={valid ? 'secondary' : 'primary'}
            onClick={() => (window.location.hash = `#/broadcast${relayQuerySuffix()}`)}
          >
            <ScreenIcon /> Start a stream
          </Button>
          {calls && (
            <Button variant="secondary" onClick={() => (window.location.hash = `#/call${relayQuerySuffix()}`)}>
              <CameraIcon /> {START_CALL_LABEL}
            </Button>
          )}
        </div>
      </GlassPanel>

      <div className={styles.bottom}>
      {/* The server chip: a footer-weight word on the default relay, a chip
          naming the host on any other, hidden when the deployment disallows
          custom relays. */}
      <div className={styles.chipRow}>
        <ServerChip />
        {unsavedOverride && (
          <Button variant="secondary" onClick={saveAndUseOverride}>
            Save and use this server
          </Button>
        )}
      </div>
      {relayLinkNote !== null && (
        <p className={styles.hint} role="status">
          {relayLinkNote}
        </p>
      )}

      {/* Unobtrusive links, all the same quiet weight. "Get the app" is here
          because the native apps are the one thing this UI may send someone
          to fetch; the outbound links open a new tab so the join card is
          never lost. */}
      <footer className={styles.foot}>
        <a href={SITE_URL} target="_blank" rel="noopener noreferrer">
          About
        </a>
        <span className={styles.footSep} aria-hidden="true">
          ·
        </span>
        <a href={SITE_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
          Get the app
        </a>
        <span className={styles.footSep} aria-hidden="true">
          ·
        </span>
        <a href="#/terms">Terms of use</a>
        <span className={styles.footSep} aria-hidden="true">
          ·
        </span>
        <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer">
          GitHub
        </a>
        {/* R100 (docs/103 OD25, D22): the deployment's own contact, and the
            blocked list once there is one. Neither appears otherwise. */}
        {contact !== null && (
          <>
            <span className={styles.footSep} aria-hidden="true">
              ·
            </span>
            <span data-testid="landing-contact">
              {CONTACT_LABEL}: <ContactLink contact={contact} />
            </span>
          </>
        )}
        {anyBlocked && (
          <>
            <span className={styles.footSep} aria-hidden="true">
              ·
            </span>
            <a href="#/blocked">{BLOCKED_PAGE_TITLE}</a>
          </>
        )}
      </footer>
      </div>
      {leftNote && (
        <Toast className={styles.leftToast}>
          Left {leftNote.kind === 'room' ? `room ${leftNote.code}` : leftNote.code} ·{' '}
          <a className={styles.rejoin} href={leftNote.href}>
            Rejoin
          </a>
        </Toast>
      )}
    </div>
  );
}
