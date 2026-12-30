// R97 (docs/100 D16, §5.4; canvas boards 7, 9): the prompt under the header.
// Not a modal: the call keeps running under it. One knock is its name with
// Decline and Let in; two and more fold into one prompt whose button opens
// People, where the Waiting section is the prompt. It does not fade with the
// chrome (docs/95 OD7): a fading prompt is a missed knock.

import styles from './ask.module.css';
import { Button } from '../../../ui/Button';
import { IconButton } from '../../../ui/IconButton';
import { CloseIcon } from '../../../ui/Icons';
import type { RoomKnockEntry } from '../../../transport/wire';
import { initialOf } from '../stage/stagePeople';
import {
  DECLINE_LABEL,
  KNOCK_ANYONE_LINE,
  LET_IN_LABEL,
  SEE_WHO_LABEL,
  declineNameLabel,
  knockWantsToJoin,
  knocksWantToJoin,
} from '../roomCopy';

interface Props {
  knocks: readonly RoomKnockEntry[];
  phone: boolean;
  onLetIn: (knockId: number) => void;
  onDecline: (knockId: number) => void;
  onSeeWho: () => void;
}

export function KnockPrompt({ knocks, phone, onLetIn, onDecline, onSeeWho }: Props) {
  if (knocks.length === 0) return null;
  if (knocks.length >= 2) {
    const title = knocksWantToJoin(knocks.length);
    return (
      <section className={styles.prompt} data-phone={phone ? 'true' : undefined} role="alert" aria-label={title} data-testid="knock-prompt">
        <span className={styles.initial} aria-hidden="true">
          {knocks.length}
        </span>
        <span className={styles.promptText}>
          <span className={styles.promptTitle}>{title}</span>
          {!phone && <span className={styles.promptLine}>{KNOCK_ANYONE_LINE}</span>}
        </span>
        <span className={styles.promptActions}>
          <Button onClick={onSeeWho}>{SEE_WHO_LABEL}</Button>
        </span>
      </section>
    );
  }
  const k = knocks[0];
  const title = knockWantsToJoin(k.nickname);
  return (
    <section className={styles.prompt} data-phone={phone ? 'true' : undefined} role="alert" aria-label={title} data-testid="knock-prompt">
      <span className={styles.initial} aria-hidden="true">
        {initialOf(k.nickname)}
      </span>
      <span className={styles.promptText}>
        <span className={styles.promptTitle}>{title}</span>
        {!phone && <span className={styles.promptLine}>{KNOCK_ANYONE_LINE}</span>}
      </span>
      <span className={styles.promptActions}>
        {phone ? (
          <IconButton label={declineNameLabel(k.nickname)} onClick={() => onDecline(k.knockId)}>
            <CloseIcon />
          </IconButton>
        ) : (
          <Button variant="secondary" onClick={() => onDecline(k.knockId)}>
            {DECLINE_LABEL}
          </Button>
        )}
        <Button onClick={() => onLetIn(k.knockId)}>{LET_IN_LABEL}</Button>
      </span>
    </section>
  );
}
