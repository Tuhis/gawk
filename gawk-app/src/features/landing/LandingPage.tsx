import { useEffect, useState } from 'react';
import styles from './landing.module.css';
import { CodeInput } from './CodeInput';
import { Button } from '../../ui/Button';
import { GlassPanel } from '../../ui/GlassPanel';
import { isValidBroadcastId } from '../../lib/broadcastId';
import { SITE_DOWNLOAD_URL, SITE_URL, SOURCE_URL, getOperatorContact, startCallsEnabled } from '../../config';
import { ContactLink } from '../report/Contact';
import { useBlockStore } from '../report/blockStore';
import { BLOCKED_PAGE_TITLE, CONTACT_LABEL } from '../report/reportCopy';
import { JOIN_WITH_CODE_HEADING, START_CALL_LABEL } from '../room/roomCopy';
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

// The front door. Segmented code entry is the hero; the quiet "start a
// stream" link sits below, with "start a call" beside it where the deployment
// offers calls (R91, docs/95 OD1). A friend handed a #/view/<id> link never
// sees this page.
export function LandingPage() {
  const contact = getOperatorContact();
  const anyBlocked = useBlockStore((s) => s.entries.length > 0);
  const [code, setCode] = useState('');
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
      <GlassPanel className={styles.card}>
        <div className={styles.brand}>gawk</div>
        <h1 className={styles.prompt}>{JOIN_WITH_CODE_HEADING}</h1>

        <CodeInput
          value={code}
          onChange={setCode}
          onComplete={(id) => join(id)}
          onEnter={() => join()}
          autoFocus
        />
        <p className={styles.hint}>enter the 6-character code</p>

        <Button className={styles.join} disabled={!valid} onClick={() => join()}>
          Join
        </Button>

        <div className={styles.divider}>
          <span>or</span>
        </div>

        <div className={styles.startRow}>
          {calls && (
            <button className={styles.startLink} onClick={() => (window.location.hash = `#/call${relayQuerySuffix()}`)}>
              {START_CALL_LABEL} <span aria-hidden="true">→</span>
            </button>
          )}
          <button
            className={styles.startLink}
            onClick={() => (window.location.hash = `#/broadcast${relayQuerySuffix()}`)}
          >
            Start a stream <span aria-hidden="true">→</span>
          </button>
        </div>
      </GlassPanel>

      {/* The server chip: quiet on the default relay, hidden when the
          deployment disallows custom relays. */}
      <div className={styles.chipRow}>
        <ServerChip />
        {unsavedOverride && (
          <Button variant="secondary" onClick={saveAndUseOverride}>
            Save and use this server
          </Button>
        )}
      </div>
      {leftNote && (
        <Toast className={styles.leftToast}>
          Left {leftNote.kind === 'room' ? `room ${leftNote.code}` : leftNote.code} ·{' '}
          <a className={styles.rejoin} href={leftNote.href}>
            Rejoin
          </a>
        </Toast>
      )}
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
  );
}
