// R97 (docs/100 D16, §5.4): one soft, short tone when a knock first appears,
// through the room's own audio context. The caller decides when (never twice
// for one knock, never while Deafened); this only plays it, and a context
// that cannot play (none yet, suspended, refused) costs the chime, nothing
// else.

export const CHIME_MS = 220;

export function playKnockChime(ctx: AudioContext | null): void {
  if (!ctx) return;
  try {
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, t);
    osc.frequency.exponentialRampToValueAtTime(660, t + CHIME_MS / 1000);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + CHIME_MS / 1000);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + CHIME_MS / 1000 + 0.02);
  } catch {
    // No chime; the prompt and the title still say it.
  }
}

// Which knocks are new since the last look: each knock ID chimes once.
// `seen` is updated in place.
export function newKnockIds(seen: Set<number>, ids: readonly number[]): number[] {
  const fresh = ids.filter((id) => !seen.has(id));
  for (const id of fresh) seen.add(id);
  return fresh;
}
