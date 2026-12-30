// R100's vocabularies as the portal shows them (docs/103 §5.3, D12).

import type {
  ReportCategory,
  ReportDismissReason,
  ReportIncident,
  ReportResolution,
} from '../api/types.ts';

/** The labels the apps show the reporter, so the operator reads the same words. */
export const CATEGORY_LABELS: Record<ReportCategory, string> = {
  sexual: 'Sexual content',
  violence: 'Violence or gore',
  harassment: 'Harassment or hate',
  spam: 'Spam or scam',
  illegal: 'Illegal content or child safety',
  other: 'Something else',
};

export function categoryLabel(c: string): string {
  return CATEGORY_LABELS[c as ReportCategory] ?? c;
}

export const REPORT_DISMISS_REASONS: readonly { value: ReportDismissReason; label: string }[] = [
  { value: 'not_a_violation', label: 'Not a violation' },
  { value: 'duplicate', label: 'Duplicate' },
  { value: 'other', label: 'Other' },
];

const RESOLUTION_LABELS: Record<ReportResolution, string> = {
  dismissed: 'dismissed',
  killed: 'broadcast ended',
  banned: 'banned',
  removed: 'removed from the room',
  removed_banned: 'removed and banned',
};

export function describeReportResolution(r: Pick<ReportIncident, 'resolution' | 'resolutionReason'>): string {
  const base = r.resolution ? RESOLUTION_LABELS[r.resolution] ?? r.resolution : 'resolved';
  if (r.resolution === 'dismissed' && r.resolutionReason) {
    const reason = REPORT_DISMISS_REASONS.find((d) => d.value === r.resolutionReason)?.label ?? r.resolutionReason;
    return `${base} (${reason.toLowerCase()})`;
  }
  return base;
}

/** Who or what an incident is about, in a few words. */
export function reportTarget(r: ReportIncident): string {
  switch (r.targetKind) {
    case 'person':
      return r.targetNickname || `participant ${r.participantId ?? '?'}`;
    case 'voiceUser':
      return `${r.voiceName || r.targetNickname || 'a voice user'} (Mumble)`;
    default:
      return r.broadcastIds.length > 0 ? `stream ${r.broadcastIds[0]}` : 'a stream';
  }
}
