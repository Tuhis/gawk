import type { BroadcastKind } from '../api/types.ts';

/**
 * What a broadcast is, in words, when it is not a stream (R89, docs/93 D12).
 * `Camera` for a participant's camera in a room. A kind this build does not
 * know is shown as the relay spelled it: an unlabelled row would read as a
 * stream, which is the one thing it is known not to be.
 */
export function kindLabel(kind: BroadcastKind | null | undefined): string {
  if (!kind) return '';
  return kind === 'camera' ? 'Camera' : kind;
}
