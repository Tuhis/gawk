import { useCallback, useEffect, useState } from 'react';
import styles from './broadcaster.module.css';
import { InviteCard } from '../../ui/InviteCard';
import { buildRoomLink, buildViewLink, canShareLinks, shareLinkOrCopy } from '../../lib/shareLink';
import { useFlash } from '../../lib/useFlash';
import { useTouch } from '../../lib/touch';
import { Toast } from '../../ui/Toast';
import { useCompact } from '../../lib/useMediaMatch';

export const LIVE_INVITE = {
  title: 'You’re live. Invite people',
  body: 'Anyone with the link or the code can watch.',
  scan: {
    label: 'QR code for the stream link',
    title: 'Or scan with a phone',
    body: 'It opens in the phone’s browser. The code works on the start page.',
  },
};

export const ROOM_INVITE = {
  body: 'Anyone with the link or the code can watch and add their own stream.',
  label: 'QR code for the room link',
};

// Whether the live stage still has to say how people get in: from going live
// until someone watches or the card is closed. Per broadcast, kept by the
// screen so a hop into a room and back doesn't bring it up again.
export function useLiveInvite(onStage: boolean, viewerCount: number | null | undefined) {
  const [done, setDone] = useState(false);
  const watched = (viewerCount ?? 0) > 0;
  useEffect(() => {
    if (!onStage) setDone(false);
    else if (watched) setDone(true);
  }, [onStage, watched]);
  return { inviteOpen: onStage && !done && !watched, closeInvite: () => setDone(true) };
}

export function LiveInvite({
  broadcastId,
  onCopy,
  onShare,
  onClose,
}: {
  broadcastId: string;
  onCopy: () => void;
  onShare: (() => void) | null;
  onClose: () => void;
}) {
  const compact = useCompact();
  return (
    <div className={styles.invite}>
      <InviteCard
        title={LIVE_INVITE.title}
        code={broadcastId}
        link={buildViewLink(broadcastId)}
        copyLabel="Copy link"
        onCopy={onCopy}
        shareLabel="Share link"
        onShare={onShare}
        scan={compact ? null : LIVE_INVITE.scan}
        onClose={onClose}
      >
        <p className={styles.cardText}>{LIVE_INVITE.body}</p>
      </InviteCard>
    </div>
  );
}

// The same card over the stream's room: the room's link is the one to share.
export function RoomLiveInvite({ code, onClose }: { code: string; onClose: () => void }) {
  const compact = useCompact();
  const touch = useTouch();
  const [copied, flashCopied] = useFlash(1800);
  const link = buildRoomLink(code);
  const copy = useCallback(() => {
    void navigator.clipboard?.writeText(link).then(flashCopied);
  }, [link, flashCopied]);
  return (
    <>
      <div className={styles.invite}>
        <InviteCard
          title={LIVE_INVITE.title}
          code={code}
          link={link}
          copyLabel="Copy link"
          onCopy={copy}
          shareLabel="Share link"
          onShare={touch && canShareLinks() ? () => shareLinkOrCopy({ url: link, text: `Join ${code} on gawk` }, copy) : null}
          scan={compact ? null : { ...LIVE_INVITE.scan, label: ROOM_INVITE.label }}
          onClose={onClose}
        >
          <p className={styles.cardText}>{ROOM_INVITE.body}</p>
        </InviteCard>
      </div>
      {copied && <Toast>Room link copied</Toast>}
    </>
  );
}
