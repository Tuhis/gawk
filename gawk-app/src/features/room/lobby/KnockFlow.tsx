// Asking to be let in (R97 AJ6, docs/100 §5.3; canvas boards 4-6): the
// lobby's form becomes the waiting page, and the knock's answer one card.
//
// The knock is its own session (transport/room-knock.ts): no roster, no
// media, no voice, no room session. It is dialed on mount and on Ask again,
// never on a re-render, a macrotask later (StrictMode's double mount must
// not knock twice). Unmounting it is Cancel.
//
//   waiting      "Asking to be let in…", the count, the name they see,
//                Cancel and "Keep this page open…"
//   nobody       someone asked while nobody inside can answer: still
//                waiting, its own card, Cancel
//   admitted     the pass goes to `onAdmitted`; the room view mounts with
//                it, as Join call mounts it (D17)
//   declined     "You weren't let in", Ask again after the cooldown,
//                counted down; a cooldown of 0 is "not in this room again"
//   expired      "Nobody answered", Ask again
//   ended        "This call has ended" (today's card)
//   refused      "This call isn't taking requests from you"
//   lost         the knock dropped twice with no answer: the room view's
//                own "lost" card, Ask again
//
// A first dial refused before the upgrade has a status the browser hides:
// 409 (the room no longer asks) is the one a person can act on, so the page
// joins as it would have without the setting (`onUnavailable`); a room that
// does ask then refuses the join, and the room view says so.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import styles from './lobby.module.css';
import { Button } from '../../../ui/Button';
import { CodeChip } from '../../../ui/Chips';
import { GlassPanel } from '../../../ui/GlassPanel';
import { HOME } from '../../../routing';
import { buildRoomLink } from '../../../lib/shareLink';
import { RoomKnockSession } from '../../../transport/room-knock';
import { bytesToHex } from '../../../transport/connection';
import {
  ROOM_KNOCK_ADMITTED,
  ROOM_KNOCK_DECLINED,
  ROOM_KNOCK_ENDED,
  ROOM_KNOCK_EXPIRED,
  ROOM_KNOCK_REFUSED,
  type RoomKnock,
} from '../../../transport/wire';
import { selectCertHashList, useTransportStore } from '../../../state/transportStore';
import { ServerIndicator } from '../../servers/ServerIndicator';
import { initialOf } from '../stage/stagePeople';
import { errorCard } from '../roomCopy';
import {
  BACK_TO_START_LABEL,
  CALL_OVER_CARD,
  KNOCK_CANCEL_LABEL,
  KNOCK_DECLINED_CARD,
  KNOCK_EXPIRED_CARD,
  KNOCK_KEEP_OPEN,
  KNOCK_NOBODY_CARD,
  KNOCK_REFUSED_TITLE,
  KNOCK_SEEN_AS,
  KNOCK_TAB_TITLE,
  KNOCK_WAITING_TITLE,
  ASK_AGAIN_LABEL,
  askAgainLabel,
  knockWaitingLine,
} from './lobbyCopy';

type KnockView =
  | { kind: 'waiting' }
  | { kind: 'nobody' }
  | { kind: 'declined'; until: number }
  | { kind: 'expired' }
  | { kind: 'ended' }
  | { kind: 'refused' }
  | { kind: 'lost' };

interface Props {
  code: string;
  nickname: string;
  // How many are in the call, from the lobby's peek; null when unknown.
  count: number | null;
  // Let in: the pass (hex). Called once.
  onAdmitted: (passHex: string) => void;
  // Cancel, back to the lobby.
  onCancel: () => void;
  // The knock was refused before it began (see above).
  onUnavailable: () => void;
}

// One card of the knock's ending, in the after-call screen's look. Also the
// removed person's card (RoomScreen).
export function OutcomeCard({
  title,
  body,
  testId,
  children,
}: {
  title: string;
  body?: string;
  testId: string;
  children?: ReactNode;
}) {
  return (
    <div className={styles.root} data-testid={testId}>
      <div className={styles.bg} aria-hidden="true" />
      <GlassPanel className={styles.ended} role="main">
        <span className={styles.brand}>gawk</span>
        <h1 className={styles.endedTitle}>{title}</h1>
        {body !== undefined && <p className={styles.endedText}>{body}</p>}
        <div className={styles.endedActions}>{children}</div>
        <a className={styles.back} href={HOME}>
          {BACK_TO_START_LABEL}
        </a>
      </GlassPanel>
    </div>
  );
}

function viewFor(k: RoomKnock): KnockView {
  switch (k.state) {
    case ROOM_KNOCK_DECLINED:
      return k.retryAfter === 0 ? { kind: 'refused' } : { kind: 'declined', until: Date.now() + (k.retryAfter ?? 0) * 1000 };
    case ROOM_KNOCK_EXPIRED:
      return { kind: 'expired' };
    case ROOM_KNOCK_ENDED:
      return { kind: 'ended' };
    case ROOM_KNOCK_REFUSED:
      return { kind: 'refused' };
    default:
      return { kind: 'lost' };
  }
}

export function KnockFlow({ code, nickname, count, onAdmitted, onCancel, onUnavailable }: Props) {
  const serverUrl = useTransportStore((s) => s.serverUrl);
  const certHashHex = useTransportStore(selectCertHashList);
  const [view, setView] = useState<KnockView>({ kind: 'waiting' });
  // The clock the declined card counts down by.
  const [now, setNow] = useState(() => Date.now());
  // Bumped by Ask again: a new knock.
  const [attempt, setAttempt] = useState(0);
  const cbRef = useRef({ onAdmitted, onUnavailable });
  cbRef.current = { onAdmitted, onUnavailable };
  // The connection settings at the click that started this knock, not at a
  // re-render: a knock is dialed on mount and on Ask again only.
  const dialRef = useRef({ serverUrl, certHashHex, code, nickname });
  dialRef.current = { serverUrl, certHashHex, code, nickname };

  useEffect(() => {
    let session: RoomKnockSession | null = null;
    let active = true;
    const dial = setTimeout(() => {
      const d = dialRef.current;
      session = new RoomKnockSession(
        { serverUrl: d.serverUrl, certHashHex: d.certHashHex, code: d.code, nickname: d.nickname },
        {
          onWaiting: (answerable) => {
            if (active) setView({ kind: answerable ? 'waiting' : 'nobody' });
          },
          onFinal: (k) => {
            if (!active) return;
            if (k.state === ROOM_KNOCK_ADMITTED && k.pass) {
              cbRef.current.onAdmitted(bytesToHex(k.pass));
              return;
            }
            setNow(Date.now());
            setView(viewFor(k));
          },
          onUnavailable: () => {
            if (active) cbRef.current.onUnavailable();
          },
          onLost: () => {
            if (active) setView({ kind: 'lost' });
          },
        },
      );
      session.start();
    }, 0);
    return () => {
      active = false;
      clearTimeout(dial);
      session?.stop();
    };
  }, [attempt]);

  // The tab says it is waiting while it is (canvas board 4).
  const waiting = view.kind === 'waiting' || view.kind === 'nobody';
  useEffect(() => {
    if (!waiting || typeof document === 'undefined') return;
    const before = document.title;
    document.title = KNOCK_TAB_TITLE;
    return () => {
      document.title = before;
    };
  }, [waiting]);

  // The declined card's countdown.
  const until = view.kind === 'declined' ? view.until : 0;
  useEffect(() => {
    if (until === 0) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [until]);

  const askAgain = () => {
    setView({ kind: 'waiting' });
    setAttempt((n) => n + 1);
  };

  if (view.kind === 'nobody') {
    return (
      <OutcomeCard title={KNOCK_NOBODY_CARD.title} body={KNOCK_NOBODY_CARD.body} testId="knock-nobody">
        <Button variant="secondary" className={styles.rejoin} onClick={onCancel}>
          {KNOCK_CANCEL_LABEL}
        </Button>
      </OutcomeCard>
    );
  }
  if (view.kind === 'declined') {
    const left = Math.max(0, Math.ceil((view.until - now) / 1000));
    return (
      <OutcomeCard title={KNOCK_DECLINED_CARD.title} body={KNOCK_DECLINED_CARD.body} testId="knock-declined">
        <Button className={styles.rejoin} disabled={left > 0} onClick={askAgain}>
          {askAgainLabel(left)}
        </Button>
      </OutcomeCard>
    );
  }
  if (view.kind === 'expired') {
    return (
      <OutcomeCard title={KNOCK_EXPIRED_CARD.title} body={KNOCK_EXPIRED_CARD.body} testId="knock-expired">
        <Button className={styles.rejoin} onClick={askAgain}>
          {ASK_AGAIN_LABEL}
        </Button>
      </OutcomeCard>
    );
  }
  if (view.kind === 'ended') {
    return <OutcomeCard title={CALL_OVER_CARD.title} body={CALL_OVER_CARD.body} testId="call-over" />;
  }
  if (view.kind === 'refused') {
    return <OutcomeCard title={KNOCK_REFUSED_TITLE} testId="knock-refused" />;
  }
  if (view.kind === 'lost') {
    const lost = errorCard('lost');
    return (
      <OutcomeCard title={lost.title} body={lost.body} testId="knock-lost">
        <Button className={styles.rejoin} onClick={askAgain}>
          {ASK_AGAIN_LABEL}
        </Button>
      </OutcomeCard>
    );
  }

  // Waiting (canvas board 4): the lobby's layout, the form become the wait.
  const chip = <CodeChip code={code} kind="Room" copyLabel="Copy link" copied={false} onCopy={() => void navigator.clipboard?.writeText(buildRoomLink(code))} />;
  return (
    <div className={styles.root} data-testid="knock-waiting">
      <div className={styles.bg} aria-hidden="true" />
      <GlassPanel className={styles.lobby} role="main">
        <div className={styles.phoneHead}>
          <span className={styles.brand}>gawk</span>
          {chip}
        </div>
        <div className={styles.previewCol}>
          <div className={styles.preview} aria-hidden="true">
            {/* Rings knock out from the initial while the request is open,
                so a quiet wait doesn't look frozen (docs/101 §5.2). */}
            <span className={styles.knockAvatar} data-testid="knock-pulse">
              <span className={styles.knockRing} />
              <span className={styles.knockRing} />
              <span className={styles.previewInitial}>{initialOf(nickname)}</span>
            </span>
            <span className={styles.previewName}>{nickname}</span>
          </div>
        </div>
        <section className={styles.side}>
          <div className={styles.head}>
            <span className={styles.codeSlot}>{chip}</span>
            <h1 className={styles.title}>{KNOCK_WAITING_TITLE}</h1>
            <p className={styles.askLead} role="status">
              {knockWaitingLine(count)}
            </p>
            <p className={styles.seenAs}>
              {KNOCK_SEEN_AS} <strong>{nickname}</strong>.
            </p>
          </div>
          <div className={styles.form}>
            <Button variant="secondary" className={styles.join} onClick={onCancel}>
              {KNOCK_CANCEL_LABEL}
            </Button>
            <p className={styles.keepOpen}>{KNOCK_KEEP_OPEN}</p>
          </div>
        </section>
      </GlassPanel>
      <ServerIndicator />
    </div>
  );
}
