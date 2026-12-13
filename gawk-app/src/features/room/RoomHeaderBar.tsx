import type { ReactNode } from 'react';
import styles from './room.module.css';
import askStyles from './ask/ask.module.css';
import { IconButton } from '../../ui/IconButton';
import { PeopleIcon } from '../../ui/Icons';
import { CodeChip, RoomCountChip } from '../../ui/Chips';
import { peopleWaitingLabel } from './roomCopy';

// The room's own header overlay: code · counts | voice · people. A host
// (the broadcaster page) replaces it with its own (RoomViewProps.header).
export function RoomHeaderBar({
  showChrome,
  sideOpen,
  code,
  shareable,
  linkCopied,
  shareLink,
  copyLink,
  creatorBadge,
  streaming,
  watching,
  voiceButton,
  waitingCount,
  panelOpen,
  togglePanel,
}: {
  showChrome: boolean;
  sideOpen: boolean;
  code: string;
  // A touch phone that can share: the code chip opens the share sheet.
  shareable: boolean;
  linkCopied: boolean;
  shareLink: () => void;
  copyLink: () => void;
  creatorBadge: ReactNode;
  streaming: number;
  watching: number;
  voiceButton: ReactNode;
  waitingCount: number;
  panelOpen: boolean;
  togglePanel: () => void;
}) {
  return (
    <div
      className={[styles.header, showChrome ? '' : styles.headerHidden].join(' ')}
      data-panel={sideOpen ? 'true' : 'false'}
      data-testid="room-header"
    >
      <div className={styles.headerLeft}>
        {/* The code chip is the share control, as the stream code chip
            is on a plain stream: click copies the room link (the More
            menu offers both copies). */}
        <CodeChip
          room
          code={code}
          copyLabel={shareable ? 'Share link' : 'Copy link'}
          share={shareable}
          copied={linkCopied}
          onCopy={shareable ? shareLink : copyLink}
        />
        {creatorBadge}
        <RoomCountChip streaming={streaming} watching={watching} />
      </div>
      <div className={styles.headerRight}>
        {voiceButton}
        {waitingCount > 0 ? (
          <span className={askStyles.badged}>
            <IconButton
              label={peopleWaitingLabel(panelOpen ? 'Hide people and chat' : 'People and chat', waitingCount)}
              aria-pressed={panelOpen}
              onClick={togglePanel}
            >
              <PeopleIcon />
            </IconButton>
            <span className={askStyles.badge} aria-hidden="true" data-testid="people-badge">
              {waitingCount}
            </span>
          </span>
        ) : (
          <IconButton
            label={panelOpen ? 'Hide people and chat' : 'People and chat'}
            aria-pressed={panelOpen}
            onClick={togglePanel}
          >
            <PeopleIcon />
          </IconButton>
        )}
      </div>
    </div>
  );
}
