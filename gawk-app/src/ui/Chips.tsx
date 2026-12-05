// The stage views' identity pieces, one component per idea (audit P3):
// the code a person shares, the live state, the audience, a room's counts
// and the "you" marker. Each screen composes these instead of drawing its
// own; their look lives in Chips.module.css only.
import { fmtWatching } from '../lib/format';
import { CopyIcon, EyeIcon, ShareIcon } from './Icons';
import styles from './Chips.module.css';

interface CodeChipProps {
  code: string;
  // A room's code reads "Room" before it, so the broadcaster in a room can
  // tell their stream's code from the room's.
  room?: boolean;
  copyLabel: string;
  copied: boolean;
  onCopy: () => void;
  // The chip opens the share sheet rather than copying (mobile review F9):
  // its glyph is the share arrow.
  share?: boolean;
}

// The whole chip is the copy button: the code is what people share, so the
// big target copies its link.
export function CodeChip({ code, room = false, copyLabel, copied, onCopy, share = false }: CodeChipProps) {
  return (
    <button
      type="button"
      className={styles.code}
      title={room ? 'Room code' : 'Stream code'}
      // The label replaces the button's content as its name, so it carries
      // what the chip shows: a streamer in a room has two side by side
      // (review, #919), and the visible text belongs in the name.
      aria-label={copied ? 'Copied' : `${copyLabel}: ${room ? 'Room ' : ''}${code}`}
      data-share={share ? 'true' : undefined}
      onClick={onCopy}
      data-testid={room ? 'room-code' : 'stream-code'}
    >
      {room && <span className={styles.kind}>Room</span>}
      <code className={styles.codeText}>{code}</code>
      {share ? <ShareIcon /> : <CopyIcon />}
    </button>
  );
}

export type LiveState = 'live' | 'connecting' | 'reconnecting' | 'ended' | 'error';

const LIVE_LABEL: Record<LiveState, string> = {
  live: 'LIVE',
  connecting: 'CONNECTING',
  reconnecting: 'RECONNECTING',
  ended: 'ENDED',
  error: 'ERROR',
};

// The live state as a badge: a dot and an uppercase word.
export function LiveBadge({ state = 'live' }: { state?: LiveState }) {
  return (
    <span className={styles.live} data-state={state} data-testid="live-badge">
      <span className={styles.dot} aria-hidden="true" />
      {LIVE_LABEL[state]}
    </span>
  );
}

// How many watch a stream. Always the eye: the people glyph means the
// People panel.
export function AudienceChip({ count }: { count: number }) {
  return (
    <span className={styles.chip} data-testid="audience">
      <EyeIcon /> {fmtWatching(count)}
    </span>
  );
}

// A room's two totals in one chip, beside the room's code chip.
export function RoomCountChip({ streaming, watching }: { streaming: number; watching: number }) {
  return (
    <span className={styles.chip} data-live={streaming > 0 ? 'true' : 'false'} data-testid="room-count">
      <span className={styles.streaming}>{streaming} streaming</span>
      <span className={styles.roomWatching}>
        <span aria-hidden="true">·</span>
        <EyeIcon /> {fmtWatching(watching)}
      </span>
    </span>
  );
}

// Marks the viewer's own tile, face, list row or bar.
export function YouChip() {
  return <span className={styles.you}>You</span>;
}
