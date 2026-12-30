// The stage views' identity pieces, one component per idea (audit P3):
// the code a person shares, the live state, the audience, a room's counts
// and the "you" marker. Each screen composes these instead of drawing its
// own; their look lives in Chips.module.css only.
import { fmtWatching } from '../lib/format';
import { CopyIcon, EyeIcon, ShareIcon } from './Icons';
import styles from './Chips.module.css';

interface CodeChipProps {
  code: string;
  // The word before the code. A room's always reads "Room"; a stream's reads
  // "Stream" only beside a room's, so the broadcaster in a room can tell
  // them apart.
  kind?: 'Room' | 'Stream';
  copyLabel: string;
  copied: boolean;
  onCopy: () => void;
  // The chip opens the share sheet rather than copying (mobile review F9):
  // its glyph is the share arrow.
  share?: boolean;
}

// The whole chip is the copy button: the code is what people share, so the
// big target copies its link.
export function CodeChip({ code, kind, copyLabel, copied, onCopy, share = false }: CodeChipProps) {
  const room = kind === 'Room';
  return (
    <button
      type="button"
      className={styles.code}
      title={room ? 'Room code' : 'Stream code'}
      // The label replaces the button's content as its name, so it carries
      // what the chip shows: a streamer in a room has two side by side
      // (review, #919), and the visible text belongs in the name.
      aria-label={copied ? 'Copied' : `${copyLabel}: ${kind ? `${kind} ` : ''}${code}`}
      data-share={share ? 'true' : undefined}
      onClick={onCopy}
      data-testid={room ? 'room-code' : 'stream-code'}
    >
      {kind && <span className={styles.kind}>{kind}</span>}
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

// A room's two totals in one chip, beside the room's code chip. In a call
// (`inCall`, how many are in it) nobody is "watching": it is one number.
export function RoomCountChip({
  streaming,
  watching,
  inCall = null,
}: {
  streaming: number;
  watching: number;
  inCall?: number | null;
}) {
  if (inCall !== null) {
    return (
      <span className={styles.chip} data-testid="room-count">
        <span>{inCall} in the call</span>
      </span>
    );
  }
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
