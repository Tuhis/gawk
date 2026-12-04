// Where a voice-only room's voice sits in the room's footer row (UX audit
// P4, docs/82): at the centre of the view while each side fits in its half,
// evenly between the groups when one side is wider than that, and on its own
// row above the footer when the groups and voice do not fit in one row.
// `room` is the row's width once voice, the two gaps and the padding are
// taken; widths are content widths (scrollWidth), which do not change with
// the choice, so it cannot flip back and forth.
export type VoiceFooterFit = 'centre' | 'between' | 'stacked';

export function voiceFooterFit(w: { left: number; right: number; voice: number; room: number }): VoiceFooterFit {
  if (w.voice > 0 && w.left + w.right > w.room) return 'stacked';
  return 2 * Math.max(w.left, w.right) <= w.room ? 'centre' : 'between';
}
