import type { MouseEvent, ReactNode } from 'react';
import styles from './room.module.css';
import { Button } from '../../ui/Button';
import { GlassPanel } from '../../ui/GlassPanel';
import { QrCode } from '../../ui/QrCode';
import { ObsIcon, ScreenIcon } from '../../ui/Icons';
import { buildRoomLink } from '../../lib/shareLink';
import { useSlowConnectHint } from '../../lib/slowConnectHint';
import type { RoomStatus } from '../../state/roomStore';
import type { RoomFailureKind, RoomTarget } from '../../transport/room-session';
import { REMOVED_TITLE, removedBody } from './lobby/lobbyCopy';
import {
  ATTACH_GATED_CARD,
  ATTACH_GATED_PILL,
  ATTACH_REFUSED_CARD,
  CALL_STARTING,
  COPY_LINK_LABEL,
  EMPTY_ROOM_CARD,
  HIDDEN_CARD,
  INVITE_CARD,
  INVITE_SCAN,
  NONE_CHOSEN_CARD,
  OBS_CANCEL_LABEL,
  OBS_PAGE_LABEL,
  OWN_REMOVED_CARD,
  SHARE_LINK_LABEL,
  START_FROM_OBS_LABEL,
  callErrorCard,
  endedCard,
  errorCard,
} from './roomCopy';
import type { RoomVisibility } from './roomPrefs';
import type { ObsStatus } from './useRoomShareActions';

// One card in the middle of the stage, clear of the panel. `idle`: a quiet
// stage's card (nobody streaming, invite people), which steps aside for a
// phone's bottom sheet (room.module.css). Every other card is never idle
// and stays above the sheet.
function RoomCard({
  sideOpen,
  title,
  body,
  hint,
  actions,
  idle = false,
}: {
  sideOpen: boolean;
  title: string;
  body: string;
  hint?: string | null;
  actions?: ReactNode;
  idle?: boolean;
}) {
  return (
    <div className={styles.center} data-panel={sideOpen ? 'true' : 'false'} data-idle={idle ? 'true' : undefined}>
      <GlassPanel className={styles.card}>
        <h2 className={styles.cardTitle}>{title}</h2>
        <p className={styles.cardText}>{body}</p>
        {hint && <p className={styles.cardText}>{hint}</p>}
        {actions && <div className={styles.cardActions}>{actions}</div>}
      </GlassPanel>
    </div>
  );
}

// R91 (docs/95 §5.4): alone in a call, the card is the way to get someone
// else in. It goes when a second person is in the room.
function InviteCard({
  sideOpen,
  code,
  copyLink,
  canShare,
  shareLink,
  narrow,
  inviteAskLine,
}: {
  sideOpen: boolean;
  code: string;
  copyLink: () => void;
  canShare: boolean;
  shareLink: () => void;
  narrow: boolean;
  inviteAskLine: string | null;
}) {
  return (
    <div className={styles.center} data-panel={sideOpen ? 'true' : 'false'} data-idle="true">
      <GlassPanel className={styles.card} data-testid="invite-card">
        <h2 className={styles.cardTitle}>{INVITE_CARD.title}</h2>
        <p className={styles.inviteLink} data-testid="invite-link">
          {buildRoomLink(code)}
        </p>
        <div className={styles.cardActions}>
          <Button onClick={copyLink}>{COPY_LINK_LABEL}</Button>
          {canShare && (
            <Button variant="secondary" onClick={shareLink}>
              {SHARE_LINK_LABEL}
            </Button>
          )}
        </div>
        {/* CL12: the same link as a QR code, for a phone pointed at this
            screen. Not on a phone, which already holds the link. */}
        {!narrow && (
          <div className={styles.inviteScan} data-testid="invite-scan">
            <QrCode text={buildRoomLink(code)} label={INVITE_SCAN.label} />
            <div>
              <strong className={styles.inviteScanTitle}>{INVITE_SCAN.title}</strong>
              <p className={styles.inviteScanText}>{INVITE_SCAN.body}</p>
            </div>
          </div>
        )}
        {inviteAskLine !== null ? (
          <p className={styles.cardText} data-testid="invite-ask">
            {inviteAskLine}
          </p>
        ) : (
          <p className={styles.cardText}>{INVITE_CARD.body}</p>
        )}
      </GlassPanel>
    </div>
  );
}

export interface RoomCardsProps {
  status: RoomStatus;
  ready: boolean;
  target: RoomTarget;
  everJoined: boolean;
  errorKind: RoomFailureKind | null;
  secretRefused: boolean;
  endReason: number | null;
  endRequested: boolean;
  // Removed by a keeper, and no host to show its own card (onRemoved).
  removed: boolean;
  hostShowsRemoved: boolean;
  dynamic: boolean;
  ownId: string | null;
  hostedId: string | null;
  ownRemoved: boolean;
  leave: () => void;
  exitLabel: string;
  joined: boolean;
  visibility: RoomVisibility;
  previewOnly: boolean;
  attachmentCount: number;
  shownCount: number;
  // The two ways back from an empty stage the viewer chose (docs/90 D10).
  onShowAll: () => void;
  onChoose: () => void;
  gatedOut: boolean;
  onEnterSecret: () => void;
  capable: boolean;
  othersOnStage: boolean;
  aloneInCall: boolean;
  canStartStreaming: boolean;
  obsArmedNow: boolean;
  startHere: () => void;
  desktopAction: { href: string; onClick: (e: MouseEvent) => void } | null;
  obsOffered: boolean;
  obsPageHref: string;
  shareFromObs: () => void;
  sideOpen: boolean;
  code: string;
  copyLink: () => void;
  canShare: boolean;
  shareLink: () => void;
  narrow: boolean;
  inviteAskLine: string | null;
}

// Every state of the room that is a card in the middle of the stage (and
// the gated-out pill that stands in for its card over video).
export function RoomCards({
  status,
  ready,
  target,
  everJoined,
  errorKind,
  secretRefused,
  endReason,
  endRequested,
  removed,
  hostShowsRemoved,
  dynamic,
  ownId,
  hostedId,
  ownRemoved,
  leave,
  exitLabel,
  joined,
  visibility,
  previewOnly,
  attachmentCount,
  shownCount,
  onShowAll,
  onChoose,
  gatedOut,
  onEnterSecret,
  capable,
  othersOnStage,
  aloneInCall,
  canStartStreaming,
  obsArmedNow,
  startHere,
  desktopAction,
  obsOffered,
  obsPageHref,
  shareFromObs,
  sideOpen,
  code,
  copyLink,
  canShare,
  shareLink,
  narrow,
  inviteAskLine,
}: RoomCardsProps) {
  const joining = (status === 'idle' || status === 'connecting') && ready;
  const slowHint = useSlowConnectHint(joining, status === 'error');
  // A call that never started has its own words (docs/95 §5.4); one that
  // started and then failed is a room like any other.
  const failureCard = (kind: RoomFailureKind) =>
    target.kind === 'call' && !everJoined ? callErrorCard(kind, target.publishSecret !== undefined) : errorCard(kind);
  const card = (title: string, body: string, actions?: ReactNode, idle = false) => (
    <RoomCard sideOpen={sideOpen} title={title} body={body} hint={slowHint} actions={actions} idle={idle} />
  );
  // The gated-out state takes the empty stage's card; with tiles (or under
  // None, where a card already owns the middle) it is a pill instead, so it
  // never covers video.
  const gatedCardShown = gatedOut && visibility !== 'none' && attachmentCount === 0;
  const showBackActions = (
    <>
      <Button variant="secondary" onClick={onShowAll}>
        All streams
      </Button>
      <Button variant="secondary" onClick={onChoose}>
        Choose…
      </Button>
    </>
  );

  return (
    <>
      {joining && (
        <div className={styles.center}>
          <GlassPanel className={styles.card}>
            <div className={styles.spinner} aria-hidden="true" />
            <p className={styles.cardText}>{target.kind === 'mint' ? 'Creating the room…' : target.kind === 'call' ? CALL_STARTING : 'Joining the room…'}</p>
            {slowHint && (
              <p className={styles.cardText} role="status">
                {slowHint}
              </p>
            )}
          </GlassPanel>
        </div>
      )}
      {status === 'error' &&
        errorKind &&
        card(
          secretRefused ? ATTACH_REFUSED_CARD.title : failureCard(errorKind).title,
          secretRefused ? ATTACH_REFUSED_CARD.body : failureCard(errorKind).body,
          <>
            {secretRefused && (
              <Button variant="secondary" onClick={onEnterSecret}>
                Try another secret
              </Button>
            )}
            {/* "Retry" reloads the page, which kills a live broadcast —
                so a participant that brought its own stream never gets it.
                Leaving the room is the non-destructive way out for them. */}
            {!secretRefused && ownId === null && (
              <Button variant="secondary" onClick={() => window.location.reload()}>
                Retry
              </Button>
            )}
            <Button onClick={leave}>{exitLabel}</Button>
          </>,
        )}
      {status === 'ended' &&
        removed &&
        !hostShowsRemoved &&
        card(REMOVED_TITLE, removedBody(!dynamic), <Button onClick={leave}>{exitLabel}</Button>)}
      {status === 'ended' &&
        !endRequested &&
        !removed &&
        card(
          endedCard(endReason, hostedId !== null).title,
          endedCard(endReason, hostedId !== null).body,
          <Button onClick={leave}>{exitLabel}</Button>,
        )}
      {ownRemoved &&
        status !== 'ended' &&
        card(OWN_REMOVED_CARD.title, OWN_REMOVED_CARD.body, <Button onClick={leave}>Back to my stream</Button>)}
      {(joined || status === 'reconnecting') &&
        !ownRemoved &&
        visibility === 'none' &&
        !previewOnly &&
        card(HIDDEN_CARD.title, HIDDEN_CARD.body, showBackActions)}
      {(joined || status === 'reconnecting') &&
        !ownRemoved &&
        visibility === 'some' &&
        attachmentCount > 0 &&
        shownCount === 0 &&
        card(NONE_CHOSEN_CARD.title, NONE_CHOSEN_CARD.body, showBackActions)}
      {(joined || status === 'reconnecting') &&
        !ownRemoved &&
        visibility !== 'none' &&
        attachmentCount === 0 &&
        !gatedOut &&
        // In a call the people are the stage (canvas C3), and Share screen
        // is in the call bar.
        !(capable && othersOnStage) &&
        !aloneInCall &&
        card(
          EMPTY_ROOM_CARD.title,
          EMPTY_ROOM_CARD.body,
          canStartStreaming && !obsArmedNow ? (
            <>
              <Button onClick={startHere}>Start streaming here</Button>
              {desktopAction && (
                <a href={desktopAction.href} className={styles.handoffLink} onClick={desktopAction.onClick}>
                  <ScreenIcon /> …or in the desktop app
                </a>
              )}
              {obsOffered && (
                <a
                  href={obsPageHref}
                  className={styles.handoffLink}
                  data-testid="obs-start"
                  onClick={(e) => {
                    e.preventDefault();
                    shareFromObs();
                  }}
                >
                  <ObsIcon /> {START_FROM_OBS_LABEL}
                </a>
              )}
            </>
          ) : undefined,
          true,
        )}
      {aloneInCall && !ownRemoved && visibility !== 'none' && attachmentCount === 0 && !gatedOut && (
        <InviteCard
          sideOpen={sideOpen}
          code={code}
          copyLink={copyLink}
          canShare={canShare}
          shareLink={shareLink}
          narrow={narrow}
          inviteAskLine={inviteAskLine}
        />
      )}
      {/* The gated-out state, in place of the empty-room card — "nobody
          is streaming" would be the wrong story when it is our own stream
          being kept out. */}
      {gatedCardShown &&
        card(
          ATTACH_GATED_CARD.title,
          ATTACH_GATED_CARD.body,
          <Button onClick={onEnterSecret}>Enter the secret</Button>,
        )}
      {gatedOut && !gatedCardShown && (
        <button
          type="button"
          className={[styles.topPill, styles.gatedPill].join(' ')}
          data-testid="attach-gated-pill"
          onClick={onEnterSecret}
        >
          {ATTACH_GATED_PILL}
        </button>
      )}
    </>
  );
}

// R99 (docs/102 §5.2): a room that isn't a call has no call bar, so OBS's
// status while armed and not live is a pill at the top.
export function ObsStatusPill({ status, pageHref, onCancel }: { status: ObsStatus; pageHref: string; onCancel: () => void }) {
  return (
    <div className={[styles.topPill, styles.obsPill].join(' ')} role="status" data-testid="obs-pill">
      <span className={status.problem ? styles.obsDotProblem : styles.pulse} aria-hidden="true" />
      <span className={styles.obsPillText}>
        <strong>{status.title}</strong>
        {status.body && <span className={styles.obsPillBody}>{status.body}</span>}
      </span>
      <a href={pageHref} target="_blank" rel="noopener" className={styles.obsPillLink}>
        {OBS_PAGE_LABEL} ↗
      </a>
      <button type="button" className={styles.obsPillLink} onClick={onCancel}>
        {OBS_CANCEL_LABEL}
      </button>
    </div>
  );
}
