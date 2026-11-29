import type { BroadcastKind } from '../api/types.ts';
import { kindLabel } from '../lib/kind.ts';
import ui from '../styles/ui.module.css';

/**
 * The label on a broadcast row, a content flag and a moderation dialog: a
 * moderator must know they are about to look at a person's camera, not a game,
 * before they open it. Renders nothing for a stream.
 */
export function KindBadge({ kind }: { kind?: BroadcastKind | null }) {
  const label = kindLabel(kind);
  if (!label) return null;
  return (
    <span
      className={ui.badgeWarn}
      title={
        kind === 'camera'
          ? 'A participant’s camera in a room, not a stream. It plays only inside its room.'
          : undefined
      }
    >
      {label}
    </span>
  );
}
