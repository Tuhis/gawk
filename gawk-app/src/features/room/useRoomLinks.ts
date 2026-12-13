import { useCallback, useState } from 'react';
import { buildRoomLink, canShareLinks, shareLinkOrCopy } from '../../lib/shareLink';
import { LINK_COPIED_TOAST } from './roomCopy';

// The room's link and code, copied or shared.
export function useRoomLinks({
  code,
  showToast,
  flashLinkCopied,
}: {
  code: string;
  showToast: (text: string, note?: string) => void;
  flashLinkCopied: () => void;
}) {
  const copyLink = useCallback(() => {
    if (code === '') return;
    void navigator.clipboard?.writeText(buildRoomLink(code)).then(() => {
      showToast(LINK_COPIED_TOAST.text, LINK_COPIED_TOAST.note);
      flashLinkCopied();
    });
  }, [code, showToast, flashLinkCopied]);
  // Mobile review F9: on a phone the code chip opens the share sheet.
  const [canShare] = useState(canShareLinks);
  const shareLink = useCallback(() => {
    if (code === '') return;
    shareLinkOrCopy({ url: buildRoomLink(code), text: `Join room ${code} on gawk` }, copyLink);
  }, [code, copyLink]);
  const copyCode = useCallback(() => {
    if (code === '') return;
    void navigator.clipboard?.writeText(code).then(() => showToast('Room code copied'));
  }, [code, showToast]);
  return { copyLink, canShare, shareLink, copyCode };
}
