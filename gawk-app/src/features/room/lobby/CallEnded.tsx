// After leaving a call (R91 CL9, docs/95 §5.10): "You left the call", who is
// still there, Rejoin, and the way back to the start page. The people come
// from a peek, live, so the line follows the call after you are out of it.
// With no peek to be had (an older relay, a limit) the screen stands without
// the line; when the peek says the call ended, it says so and Rejoin goes.

import styles from './lobby.module.css';
import { Button } from '../../../ui/Button';
import { GlassPanel } from '../../../ui/GlassPanel';
import { HOME } from '../../../routing';
import { BACK_TO_START_LABEL, LEFT_CALL_ENDED, LEFT_TITLE, REJOIN_LABEL, stillThere } from './lobbyCopy';
import { PeopleLine } from './PeopleLine';
import { useRoomPeek } from './useRoomPeek';

interface Props {
  code: string;
  // Back into the call, directly: no lobby.
  onRejoin: () => void;
}

export function CallEnded({ code, onRejoin }: Props) {
  const view = useRoomPeek(code);
  const over = view.status === 'ended';
  return (
    <div className={styles.root} data-testid="call-left">
      <div className={styles.bg} aria-hidden="true" />
      <GlassPanel className={styles.ended} role="main">
        <span className={styles.brand}>gawk</span>
        <h1 className={styles.endedTitle}>{LEFT_TITLE}</h1>
        {view.status === 'live' && (
          <PeopleLine names={view.peek.names} text={stillThere(view.peek.count)} dot={view.peek.count > 0} />
        )}
        {over && (
          <p className={styles.endedText} role="status">
            {LEFT_CALL_ENDED}
          </p>
        )}
        {!over && (
          <Button className={styles.rejoin} onClick={onRejoin}>
            {REJOIN_LABEL}
          </Button>
        )}
        <a className={styles.back} href={HOME}>
          {BACK_TO_START_LABEL}
        </a>
      </GlassPanel>
    </div>
  );
}
