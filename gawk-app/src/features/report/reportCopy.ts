// R100 (docs/103 §5.3, §5.4, §5.6): the words of Report and Block. The same
// words in all three apps; change them in the doc first.

import {
  REPORT_CATEGORY_HARASSMENT,
  REPORT_CATEGORY_ILLEGAL,
  REPORT_CATEGORY_OTHER,
  REPORT_CATEGORY_SEXUAL,
  REPORT_CATEGORY_SPAM,
  REPORT_CATEGORY_VIOLENCE,
} from '../../transport/wire';

// §5.3, in wire order.
export const REPORT_CATEGORIES: readonly { value: number; label: string }[] = [
  { value: REPORT_CATEGORY_SEXUAL, label: 'Sexual content' },
  { value: REPORT_CATEGORY_VIOLENCE, label: 'Violence or gore' },
  { value: REPORT_CATEGORY_HARASSMENT, label: 'Harassment or hate' },
  { value: REPORT_CATEGORY_SPAM, label: 'Spam or scam' },
  { value: REPORT_CATEGORY_ILLEGAL, label: 'Illegal content or child safety' },
  { value: REPORT_CATEGORY_OTHER, label: 'Something else' },
];

// The menus' entries.
export const REPORT_STREAM_LABEL = 'Report stream…';
export const BLOCK_STREAM_LABEL = 'Block stream…';
export const REPORT_PERSON_LABEL = 'Report…';
export const BLOCK_PERSON_LABEL = 'Block…';

// §5.4: the sheet.
export function reportTitle(name: string | null): string {
  return name === null ? 'Report this stream' : `Report ${name}`;
}
export const NOTE_LABEL = 'Add a note (optional)';
export const SEND_LABEL = 'Send';
export const DONE_LABEL = 'Done';
export const CANCEL_LABEL = 'Cancel';
export function reviewsLine(host: string): string {
  return `The operator of ${host} reviews reports.`;
}
export function voiceUserLine(name: string): string {
  return `${name} is on the voice server, not in gawk. The operator handles this in Mumble.`;
}
export function thanksLine(host: string): string {
  return `Thanks. The operator of ${host} will review this.`;
}
export function failedLine(contact: string | null): string {
  return contact === null
    ? "This report couldn't be sent. Try again."
    : `This report couldn't be sent. Try again, or write to ${contact}.`;
}
export const TRY_AGAIN_LABEL = 'Try again';

// §5.6: Block.
export function blockLabel(name: string): string {
  return `Block ${name}`;
}
export function blockTitle(name: string): string {
  return `Block ${name}?`;
}
export function blockLine(name: string, host: string): string {
  return `You won't see or hear ${name} in rooms on ${host}. They aren't told.`;
}
export const BLOCK_LIMITS =
  "A block covers the streams and person you saw. Someone who starts a new broadcast or rejoins under a new session isn't blocked. Report them so the operator can ban them.";
export const BLOCK_CONFIRM_LABEL = 'Block';
export const UNBLOCK_LABEL = 'Unblock';
// D18: what stands where a blocked person's nickname would.
export const BLOCKED_PERSON = 'Blocked person';
export const BLOCKED_STREAM_TITLE = 'You blocked this stream';

// The Blocked page (#/blocked).
export const BLOCKED_PAGE_TITLE = 'Blocked';
export const BLOCKED_EMPTY = 'Nobody is blocked.';
export function streamName(broadcastId: string): string {
  return `Stream ${broadcastId}`;
}

export const CONTACT_LABEL = 'Contact';
