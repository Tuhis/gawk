import { useEffect, useId, useRef, useState } from 'react';
import styles from './room.module.css';
import { Button } from '../../ui/Button';
import { GlassPanel } from '../../ui/GlassPanel';
import { useEscape } from '../../lib/useEscape';
import { START_SECRET_BODY, START_SECRET_TITLE } from './roomCopy';

interface Props {
  onSubmit: (secret: string) => void;
  onCancel: () => void;
  // Asked before a stream starts, not after one was kept out: nothing is
  // running yet, and the relay checks the secret before anything does.
  beforeStart?: boolean;
  // The relay is checking the submitted secret.
  checking?: boolean;
  // Why the last try didn't work. The dialog stays open for another.
  error?: string | null;
}

// The secret a gated static room wants before it will carry
// our stream. The grant rides RoomHello, not a command, so submitting this
// re-dials the control session — see RoomView's attachSecret state.
export function AttachSecretPrompt({ onSubmit, onCancel, beforeStart = false, checking = false, error = null }: Props) {
  const [draft, setDraft] = useState('');
  const clean = draft.trim();
  const inputRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  // Typing replaces the secret that didn't work.
  useEffect(() => {
    if (error !== null) inputRef.current?.select();
  }, [error]);
  // Esc cancels, like the scrim; opened last, it goes before any panel.
  useEscape(true, onCancel);
  return (
    <>
      <div className={styles.scrim} onClick={onCancel} />
      <div className={styles.modalCenter}>
        {/* The dialog's name differs from the field's so each is
            unambiguous to a screen reader (and to a test query). */}
        <GlassPanel className={styles.modal} role="dialog" aria-label={beforeStart ? START_SECRET_TITLE : 'Attach secret for this room'}>
          <h2 className={styles.modalTitle}>{beforeStart ? START_SECRET_TITLE : 'Attach secret'}</h2>
          <p className={styles.cardText}>
            {beforeStart
              ? START_SECRET_BODY
              : 'Whoever set this room up has it. Your stream keeps running either way — this only decides whether the room carries it.'}
          </p>
          <form
            className={styles.modalForm}
            onSubmit={(e) => {
              e.preventDefault();
              if (clean !== '' && !checking) onSubmit(clean);
            }}
          >
            <input
              ref={inputRef}
              className={styles.modalInput}
              type="password"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={beforeStart ? 'room secret' : 'attach secret'}
              readOnly={checking}
              autoComplete="off"
              aria-invalid={error !== null || undefined}
              aria-describedby={error !== null ? errorId : undefined}
              spellCheck={false}
              aria-label={beforeStart ? 'Room secret' : 'Attach secret'}
              // eslint-disable-next-line jsx-a11y/no-autofocus -- the field is the dialog's sole purpose
              autoFocus
            />
            {error !== null && (
              <p id={errorId} className={styles.modalError} role="alert">
                {error}
              </p>
            )}
            <div className={styles.modalActions}>
              <Button type="button" variant="secondary" onClick={onCancel}>
                Cancel
              </Button>
              <Button type="submit" disabled={clean === '' || checking}>
                {checking ? 'Checking…' : beforeStart ? 'Continue' : 'Attach'}
              </Button>
            </div>
          </form>
        </GlassPanel>
      </div>
    </>
  );
}
