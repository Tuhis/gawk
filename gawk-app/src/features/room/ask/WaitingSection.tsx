// R97 (docs/100 §5.4; canvas boards 8, 9): People's Waiting · N section,
// above People while anyone waits, oldest first. Each row: the time waited,
// "asked before" when the address was declined before, Decline and Let in;
// Let everyone in in the head. Under the list, for a few seconds after an
// answer, who answered it.

import { useEffect, useState } from 'react';
import roomStyles from '../room.module.css';
import styles from './ask.module.css';
import { Button } from '../../../ui/Button';
import { IconButton } from '../../../ui/IconButton';
import { CloseIcon } from '../../../ui/Icons';
import { ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE, type RoomKnockEntry } from '../../../transport/wire';
import { initialOf } from '../stage/stagePeople';
import {
  ASKED_BEFORE,
  LET_EVERYONE_IN_LABEL,
  LET_IN_LABEL,
  declineNameLabel,
  letInNameLabel,
  waitedLabel,
  waitingTitle,
} from '../roomCopy';

interface Props {
  knocks: readonly RoomKnockEntry[];
  // When the queue arrived (ms): a row's wait counts on from its `waited`.
  knocksAt: number;
  answerLine: string | null;
  onLetIn: (knockId: number) => void;
  onDecline: (knockId: number) => void;
  onLetEveryoneIn: () => void;
}

export function WaitingSection({ knocks, knocksAt, answerLine, onLetIn, onDecline, onLetEveryoneIn }: Props) {
  // The waits move on while the list is open.
  const [now, setNow] = useState(() => Date.now());
  const any = knocks.length > 0;
  useEffect(() => {
    if (!any) return;
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [any]);
  if (!any && answerLine === null) return null;
  const since = Math.max(0, Math.floor((now - knocksAt) / 1000));
  return (
    <section className={roomStyles.section} data-testid="waiting-section">
      {any && (
        <div className={styles.sectionHead}>
          <h3 className={roomStyles.sectionTitle}>{waitingTitle(knocks.length)}</h3>
          <Button variant="secondary" onClick={onLetEveryoneIn}>
            {LET_EVERYONE_IN_LABEL}
          </Button>
        </div>
      )}
      {any && (
        <ul className={roomStyles.list}>
          {knocks.map((k) => (
            <li key={k.knockId} className={styles.waitRow} data-testid="waiting-row">
              <span className={styles.waitAvatar} aria-hidden="true">
                {initialOf(k.nickname)}
              </span>
              <span className={styles.waitMain}>
                <span className={styles.waitName}>{k.nickname}</span>
                <span className={styles.waitSub}>
                  {waitedLabel(k.waited + since)}
                  {(k.flags & ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE) !== 0 && ` · ${ASKED_BEFORE}`}
                </span>
              </span>
              <IconButton label={declineNameLabel(k.nickname)} onClick={() => onDecline(k.knockId)}>
                <CloseIcon />
              </IconButton>
              <Button aria-label={letInNameLabel(k.nickname)} onClick={() => onLetIn(k.knockId)}>
                {LET_IN_LABEL}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {answerLine !== null && (
        <p className={styles.answerLine} role="status" data-testid="knock-answer-line">
          {answerLine}
        </p>
      )}
    </section>
  );
}
