// R100 (docs/103 §5.4, §5.6): the Report sheet and the Block confirmation,
// one dialog for both since the thank-you after a report offers Block. The
// caller says what the sheet is about (SafetyTarget) and how a report is
// sent; the sheet owns the form, the 10 s wait for the ack, and the block.

import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../ui/Button';
import { GlassPanel } from '../../ui/GlassPanel';
import { useEscape } from '../../lib/useEscape';
import { getOperatorContact } from '../../config';
import { MAX_REPORT_NOTE_CHARS, reportNoteLength } from '../../transport/wire';
import { useBlockStore } from './blockStore';
import { ContactLine } from './Contact';
import {
  BLOCK_CONFIRM_LABEL,
  BLOCK_LIMITS,
  CANCEL_LABEL,
  DONE_LABEL,
  NOTE_LABEL,
  REPORT_CATEGORIES,
  SEND_LABEL,
  TRY_AGAIN_LABEL,
  blockLabel,
  blockLine,
  blockTitle,
  failedLine,
  reportTitle,
  reviewsLine,
  thanksLine,
  voiceUserLine,
} from './reportCopy';
import styles from './report.module.css';

// What a sheet is about.
export interface SafetyTarget {
  // A stream, a person in the room, or a native Mumble user in its voice
  // roster (reported by name; the operator acts in murmur).
  kind: 'stream' | 'person' | 'voiceUser';
  // As seen: a nickname, a Mumble name, or a stream's label (or "Stream
  // <code>"). Never shown for a stream's report title (§5.4).
  name: string;
  // Every broadcast ID of theirs that was seen (D17).
  broadcastIds: string[];
  // A person in a room: the room's code and their participant ID.
  room?: string;
  participantId?: number;
  // Their voice roster session, when in voice.
  voiceSession?: number;
}

export type SafetySheetMode = 'report' | 'block';

// The longest a report waits for its ack (§5.4).
export const REPORT_TIMEOUT_MS = 10_000;

interface Props {
  mode: SafetySheetMode;
  target: SafetyTarget;
  // The relay's origin (the block's server) and its host as people read it.
  server: string;
  host: string;
  // Sends the report; true once the relay acked it. Absent: the sheet only
  // blocks (the server takes no reports).
  send?: (category: number, note: string) => Promise<boolean>;
  onClose: () => void;
}

type Step = 'form' | 'sending' | 'thanks' | 'failed' | 'block';

// Keeps a note to MAX_REPORT_NOTE_CHARS characters (code points).
function clampNote(note: string): string {
  const chars = [...note];
  return chars.length > MAX_REPORT_NOTE_CHARS ? chars.slice(0, MAX_REPORT_NOTE_CHARS).join('') : note;
}

export function SafetySheet({ mode, target, server, host, send, onClose }: Props) {
  const [step, setStep] = useState<Step>(mode === 'block' ? 'block' : 'form');
  const [category, setCategory] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const block = useBlockStore((s) => s.block);
  const contact = getOperatorContact();
  const titleId = useId();
  const noteId = useId();
  // A sheet closed while its report is in flight ignores the answer.
  const mounted = useRef(true);
  useEffect(() => {
    // Set here too: StrictMode runs the cleanup once before the real mount.
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEscape(step !== 'sending', onClose);

  const submit = () => {
    if (!send || category === null || step === 'sending') return;
    setStep('sending');
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), REPORT_TIMEOUT_MS);
    });
    void Promise.race([send(category, note.trim()).catch(() => false), timeout]).then((acked) => {
      if (timer !== null) clearTimeout(timer);
      if (mounted.current) setStep(acked ? 'thanks' : 'failed');
    });
  };

  const doBlock = () => {
    block({
      server,
      kind: target.kind === 'stream' ? 'stream' : 'person',
      broadcastIds: target.broadcastIds,
      ...(target.room !== undefined ? { room: target.room } : {}),
      ...(target.participantId !== undefined ? { participantId: target.participantId } : {}),
      ...(target.voiceSession !== undefined ? { voiceSession: target.voiceSession } : {}),
      nickname: target.name,
    });
    onClose();
  };

  let title: string;
  let body: React.ReactNode;
  let actions: React.ReactNode;
  if (step === 'block') {
    title = blockTitle(target.name);
    body = (
      <>
        <p className={styles.text}>{blockLine(target.name, host)}</p>
        <p className={styles.help}>{BLOCK_LIMITS}</p>
      </>
    );
    actions = (
      <>
        <Button variant="secondary" onClick={onClose}>
          {CANCEL_LABEL}
        </Button>
        <Button variant="danger" onClick={doBlock}>
          {BLOCK_CONFIRM_LABEL}
        </Button>
      </>
    );
  } else if (step === 'thanks') {
    title = reportTitle(target.kind === 'stream' ? null : target.name);
    body = <p className={styles.text}>{thanksLine(host)}</p>;
    actions = (
      <>
        <Button variant="secondary" onClick={() => setStep('block')}>
          {blockLabel(target.name)}
        </Button>
        <Button onClick={onClose}>{DONE_LABEL}</Button>
      </>
    );
  } else if (step === 'failed') {
    title = reportTitle(target.kind === 'stream' ? null : target.name);
    body = (
      <p className={styles.error} role="alert">
        {failedLine(contact)}
      </p>
    );
    actions = (
      <>
        <Button variant="secondary" onClick={onClose}>
          {CANCEL_LABEL}
        </Button>
        <Button onClick={() => setStep('form')}>{TRY_AGAIN_LABEL}</Button>
      </>
    );
  } else {
    title = reportTitle(target.kind === 'stream' ? null : target.name);
    const count = reportNoteLength(note);
    body = (
      <form
        className={styles.form}
        id={`${titleId}-form`}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <fieldset className={styles.categories} disabled={step === 'sending'}>
          <legend className={styles.visuallyHidden}>Category</legend>
          {REPORT_CATEGORIES.map((c) => (
            <label key={c.value} className={styles.category}>
              <input
                type="radio"
                name={`${titleId}-category`}
                value={c.value}
                checked={category === c.value}
                onChange={() => setCategory(c.value)}
              />
              {c.label}
            </label>
          ))}
        </fieldset>
        <label className={styles.noteLabel} htmlFor={noteId}>
          {NOTE_LABEL}
          <span className={styles.count} aria-live="polite" data-testid="note-count">
            {count}/{MAX_REPORT_NOTE_CHARS}
          </span>
        </label>
        <textarea
          id={noteId}
          className={styles.note}
          rows={3}
          value={note}
          disabled={step === 'sending'}
          onChange={(e) => setNote(clampNote(e.target.value))}
        />
        <p className={styles.help}>{target.kind === 'voiceUser' ? voiceUserLine(target.name) : reviewsLine(host)}</p>
      </form>
    );
    actions = (
      <>
        <Button variant="secondary" onClick={onClose} disabled={step === 'sending'}>
          {CANCEL_LABEL}
        </Button>
        <Button type="submit" form={`${titleId}-form`} disabled={category === null || step === 'sending'}>
          {SEND_LABEL}
        </Button>
      </>
    );
  }

  return (
    <>
      <div className={styles.scrim} onClick={step === 'sending' ? undefined : onClose} />
      <div className={styles.center}>
        <GlassPanel
          className={styles.sheet}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          data-testid={step === 'block' ? 'block-sheet' : 'report-sheet'}
        >
          <h2 id={titleId} className={styles.title}>
            {title}
          </h2>
          {body}
          <div className={styles.actions}>{actions}</div>
          <ContactLine className={styles.contact} />
        </GlassPanel>
      </div>
    </>
  );
}
