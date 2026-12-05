// "Left room MKYKK9 · Rejoin" (mobile review F8). Leaving a stream or a room
// from its own Leave button is one tap from the easiest spot on a phone, so
// the landing page it lands on offers the way back for a few seconds. The
// note lives in sessionStorage for exactly that hop: written on the way out,
// read and cleared once by the landing page.

const KEY = 'gawk:left';

export interface LeftNote {
  kind: 'stream' | 'room';
  code: string;
  // Where Rejoin goes: the same hash route, query included.
  href: string;
}

export function noteLeft(note: LeftNote): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(note));
  } catch {
    // storage refused: no rejoin offer, nothing else changes
  }
}

// Reads the note without clearing it (a React state initializer may run
// twice); clearLeftNote() consumes it once shown.
export function peekLeftNote(): LeftNote | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw === null) return null;
    const v = JSON.parse(raw) as Partial<LeftNote>;
    if ((v.kind !== 'stream' && v.kind !== 'room') || typeof v.code !== 'string' || typeof v.href !== 'string') return null;
    // Only an in-app hash route: a stored value is never a way off the site.
    if (!v.href.startsWith('#/')) return null;
    return { kind: v.kind, code: v.code, href: v.href };
  } catch {
    return null;
  }
}

export function clearLeftNote(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
}
