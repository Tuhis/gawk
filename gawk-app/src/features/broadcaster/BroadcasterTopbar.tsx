import styles from './broadcaster.module.css';
import { IconButton } from '../../ui/IconButton';
import { AudienceChip, CodeChip, LiveBadge, RoomCountChip } from '../../ui/Chips';
import { CloseIcon, PeopleIcon, PlusIcon } from '../../ui/Icons';
import type { BroadcastStats } from '../../transport/broadcaster';
import type { EncoderConfigured } from '../../media/encoder';
import type { ResolutionSelection } from '../../media/ladder';
import { fmt } from '../../lib/format';
import type { ReactNode } from 'react';
import { useCompact } from '../../lib/useMediaMatch';
import { PartyWallLine } from '../pop/PartyWallLine';
import type { RoomHeaderContext } from '../room/RoomScreen';
import { sentQuality, UPLINK_NOTICE_PILL, uplinkNoticeSentence } from './uplinkNotice';
import type { PendingRoom, RoomChoice } from './useBroadcastRoom';
import type { Status } from './usePublishSession';

function selectionLabel(selection: ResolutionSelection): string {
  if (selection === 'auto') return 'auto';
  return selection === 'native' ? 'native' : `${selection}p`;
}

function renderAutoBadge(stats: BroadcastStats | null) {
  if (!stats || stats.autoRung == null) return null;
  if (stats.autoAtFloor) {
    return (
      <span className={`${styles.badge} ${styles.warnBadge}`}>
        Encoder can't keep up even at {selectionLabel(stats.autoRung)}
      </span>
    );
  }
  if (stats.autoRung !== 'native') {
    return (
      <span className={`${styles.badge} ${styles.autoBadge}`}>Auto · {selectionLabel(stats.autoRung)}</span>
    );
  }
  return null;
}

// What the stream does about a room once it is live, on the pre-start card
// and, while a join waits, the live topbar. Its text opens the choice in
// Settings and its X means no room, which leaves a quiet way back.
export function RoomChip({
  choice,
  pendingRoom,
  locked = false,
  onChoose,
  onOpen,
}: {
  choice: RoomChoice;
  pendingRoom: PendingRoom | null;
  // The start under way can only go to this room: no X.
  locked?: boolean;
  onChoose: (choice: RoomChoice) => void;
  onOpen: () => void;
}) {
  if (choice === 'none') {
    return (
      <button type="button" className={styles.addRoom} onClick={() => onChoose('new')}>
        <PlusIcon /> Add a room
      </button>
    );
  }
  const joins = choice === 'join';
  return (
    <span className={styles.pendingRoom} role="status" data-testid={joins ? 'pending-room' : 'new-room'}>
      <button type="button" className={styles.roomChipOpen} onClick={onOpen}>
        <PeopleIcon />
        {pendingRoom ? (
          <span>
            Joins room <code>{pendingRoom.code}</code> when live
          </span>
        ) : (
          <span>{joins ? 'Joins a room: add its code' : 'Creates a new room'}</span>
        )}
      </button>
      {!locked && (
        <IconButton
          label={joins ? 'Don’t join the room' : 'Don’t create the room'}
          className={styles.hintDismiss}
          onClick={() => onChoose('none')}
        >
          <CloseIcon />
        </IconButton>
      )}
    </span>
  );
}

// Top says what it is, bottom is what you do — the viewer's and the
// room's split. The live topbar — LIVE · code · watching · badges |
// sending — is the same element on the plain live stage and over the
// room's stage: in a room it gains the room pill and the button for the
// people panel, and it follows the room's chrome fade and panel offset. The actions (stats, settings, Stop)
// are a bottom-right bar on the plain stage and join the room's footer in
// a room, in the order every stage view shares.
export function BroadcasterTopbar({
  room,
  liveBarsVisible,
  live,
  status,
  broadcastId,
  shareable,
  copied,
  shareStream,
  handleCopy,
  resumeAttempt,
  stats,
  resumeTokenHex,
  label,
  resolutionSelection,
  uplinkNoteId,
  roomChip,
  encoderInfo,
}: {
  // The room's header context when over the room's stage, else null.
  room: RoomHeaderContext | null;
  liveBarsVisible: boolean;
  live: boolean;
  status: Status;
  broadcastId: string | null;
  shareable: boolean;
  copied: boolean;
  shareStream: () => void;
  handleCopy: () => void;
  resumeAttempt: number | null;
  stats: BroadcastStats | null;
  // The resume token once it has arrived, for the party wall's Hide / Show.
  resumeTokenHex: string | null;
  label: string;
  resolutionSelection: ResolutionSelection;
  // The upload notice's sentence, which describes its pill (docs/75 §6).
  uplinkNoteId: string;
  // The room it is about to join, while that waits for the resume token.
  roomChip: ReactNode;
  encoderInfo: EncoderConfigured | null;
}) {
  // A phone's bar holds one code: in a room, the room's.
  const roomOnly = useCompact() && room !== null;
  return (
    <div
      className={[styles.topbar, (room ? room.showChrome : liveBarsVisible) ? '' : styles.chromeHidden].join(' ')}
      data-panel={room?.sideOpen ? 'true' : 'false'}
      data-testid="broadcaster-topbar"
    >
      <div className={styles.left}>
        {/* What the broadcast is, not what the page shows: a stop in flight
            (the preview still up) is no longer live. */}
        {live && <LiveBadge />}
        {broadcastId && !roomOnly && (
          <CodeChip
            code={broadcastId}
            // Beside the room's code, each chip says whose it is.
            kind={room ? 'Stream' : undefined}
            copyLabel={shareable ? 'Share link' : 'Copy link'}
            share={shareable}
            copied={copied}
            onCopy={shareable ? shareStream : handleCopy}
          />
        )}
        {status === 'reconnecting' && (
          <span className={`${styles.badge} ${styles.warnBadge}`}>
            Reconnecting{resumeAttempt != null ? ` (attempt ${resumeAttempt})` : ''}…
          </span>
        )}
        {stats?.viewerCount != null && !roomOnly && <AudienceChip count={stats.viewerCount} />}
        {/* R74 (docs/76 §7.3): on a PoP, where this is live and the party
            wall's Hide / Show. Nothing anywhere else. */}
        <PartyWallLine
          className={styles.badge}
          broadcastId={broadcastId}
          resumeTokenHex={resumeTokenHex}
          label={label}
        />
        {/* The room's own code and totals, the same chips a guest sees,
            grouped so its count is not read as this stream's. */}
        {room && (
          <span className={styles.roomGroup} data-testid="room-pill">
            <CodeChip kind="Room" code={room.code} copyLabel="Copy link" copied={room.linkCopied} onCopy={room.copyLink} />
            <RoomCountChip streaming={room.streaming} watching={room.watching} inCall={room.inCall} />
          </span>
        )}
        {!roomOnly && room?.creatorBadge}
        {renderAutoBadge(stats)}
        {stats?.encoderPressure && (
          <span className={`${styles.badge} ${styles.warnBadge}`}>
            Encoder can't keep up at {selectionLabel(resolutionSelection)}
          </span>
        )}
        {/* docs/75 RU9: frames the upload cannot carry are being dropped.
            The pill is focusable and described by its sentence, which also
            shows on hover and focus — never a hover-only title. */}
        {stats?.uplinkWarning && (
          <span className={styles.uplinkNotice}>
            <span
              className={`${styles.badge} ${styles.warnBadge}`}
              tabIndex={0}
              aria-describedby={uplinkNoteId}
            >
              {UPLINK_NOTICE_PILL}
            </span>
            <span id={uplinkNoteId} role="tooltip" className={styles.uplinkNote}>
              {uplinkNoticeSentence(selectionLabel(sentQuality(stats, resolutionSelection)))}
            </span>
          </span>
        )}
        {!room && roomChip}
      </div>
      <div className={styles.right}>
        {encoderInfo && (
          <span className={styles.sending}>
            {encoderInfo.width}×{encoderInfo.height} @ {fmt(encoderInfo.framerate, 0)}
          </span>
        )}
        {room?.voiceButton}
        {room && (
          <IconButton
            label={room.panelOpen ? 'Hide people and chat' : 'People and chat'}
            aria-pressed={room.panelOpen}
            className={room.panelOpen ? styles.pressed : undefined}
            onClick={room.togglePanel}
          >
            <PeopleIcon />
          </IconButton>
        )}
      </div>
    </div>
  );
}
