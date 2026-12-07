// The diagnostics box (R93, docs/97 D2, D15): one small line under the button
// in the call lobby and on the start card, ticked by default. A real checkbox
// inside its label, so the words toggle it too. The form around it saves the
// answer on submit, ticked or not (saveCallDiagnostics); the box itself
// remembers nothing.
//
// "What is sent" opens a small panel in place rather than the terms: a link
// left the lobby and landed at the top of fourteen sections, and a
// deployment's own terms may not have the paragraph at all. The two sentences
// describe what the app's collectors send, so they hold whatever terms a
// deployment serves. Opening it changes neither the box nor the form.

import { useEffect, useId, useRef, useState } from 'react';
import styles from './lobby.module.css';
import { useEscape } from '../../../lib/useEscape';
import { DIAGNOSTICS_INFO, DIAGNOSTICS_LABEL, DIAGNOSTICS_LINK, DIAGNOSTICS_TERMS_LINK } from './lobbyCopy';

interface Props {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export function DiagnosticsBox({ checked, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrapRef = useRef<HTMLSpanElement>(null);
  useEscape(open, () => setOpen(false));

  // A press outside the button and the panel closes it.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  return (
    <div className={styles.diag}>
      <label className={styles.diagLabel} data-testid="diagnostics-box">
        <input
          type="checkbox"
          className={styles.diagCheck}
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        {DIAGNOSTICS_LABEL}
      </label>
      <span aria-hidden="true">·</span>
      <span ref={wrapRef} className={styles.diagInfoWrap}>
        <button
          type="button"
          className={styles.diagInfoButton}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((o) => !o)}
        >
          {DIAGNOSTICS_LINK}
        </button>
        {open && (
          <div id={panelId} role="dialog" aria-label={DIAGNOSTICS_LINK} className={styles.diagInfo}>
            {DIAGNOSTICS_INFO.map((line) => (
              <p key={line}>{line}</p>
            ))}
            <a href="#/terms">{DIAGNOSTICS_TERMS_LINK}</a>
          </div>
        )}
      </span>
    </div>
  );
}
