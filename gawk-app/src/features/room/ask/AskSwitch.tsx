// R97 (docs/100 D12, D26, §5.4; canvas board 8): the keepers' switch at the
// top of People. Drawn by the panel exactly when the latest AskToJoin event
// has the keeper bit: the creator of a call, a holder of a static room's
// secret. It sends SetAskToJoin; the event that follows moves it.

import roomStyles from '../room.module.css';
import styles from './ask.module.css';
import { ASK_SWITCH_LABEL, askSwitchLine } from '../roomCopy';

interface Props {
  on: boolean;
  staticRoom: boolean;
  onChange: (on: boolean) => void;
}

export function AskSwitch({ on, staticRoom, onChange }: Props) {
  return (
    <section className={roomStyles.section} data-testid="ask-switch">
      <label className={styles.switchRow}>
        <span className={styles.switchText}>
          <span className={styles.switchTitle}>{ASK_SWITCH_LABEL}</span>
          <span className={styles.switchLine}>{askSwitchLine(staticRoom)}</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className={styles.switchInput}
          checked={on}
          aria-label={ASK_SWITCH_LABEL}
          onChange={(e) => onChange(e.target.checked)}
        />
      </label>
    </section>
  );
}
