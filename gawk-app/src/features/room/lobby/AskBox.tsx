// R97 (docs/100 §5.1, OD1; canvas board 1): the start card's one box under
// the name field, "Ask before people join". A real checkbox inside its label;
// the form saves the answer on submit (saveCallAsk), as the diagnostics box's
// form does.

import styles from './lobby.module.css';
import { START_ASK_LABEL, START_ASK_LINE } from './lobbyCopy';

export function AskBox({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className={styles.askBox} data-testid="ask-box">
      <input
        type="checkbox"
        className={styles.askCheck}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className={styles.askText}>
        <span className={styles.askTitle}>{START_ASK_LABEL}</span>
        <span className={styles.askLine}>{START_ASK_LINE}</span>
      </span>
    </label>
  );
}
