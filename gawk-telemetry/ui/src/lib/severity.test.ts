import { describe, expect, it } from 'vitest';

import { effectiveSeverity, freshnessTone, GLYPH, isSeverity, rank } from './severity.ts';

// Severity is the page's whole vocabulary: these pin the ordering a broadcast
// row is judged by, and the rule that absence of evidence is never `ok`.
describe('severity', () => {
  it('orders bad > warn > unknown > ok, and an absent severity ranks as ok', () => {
    expect(['ok', 'unknown', 'warn', 'bad'].map((s) => rank(s as never))).toEqual([0, 1, 2, 3]);
    expect(rank(undefined)).toBe(0);
  });

  it('gives every severity a distinct glyph, so hue is never the only channel', () => {
    expect(new Set(Object.values(GLYPH)).size).toBe(4);
  });

  it('shows a broadcast at its worst viewer’s severity only when that is worse', () => {
    expect(effectiveSeverity('ok', 'bad')).toBe('bad');
    expect(effectiveSeverity('ok', 'unknown')).toBe('unknown');
    expect(effectiveSeverity('bad', 'warn')).toBe('bad');
    expect(effectiveSeverity('warn', undefined)).toBe('warn');
  });

  it('recognises only the four severity words', () => {
    expect(['ok', 'warn', 'bad', 'unknown'].every(isSeverity)).toBe(true);
    expect(isSeverity('critical')).toBe(false);
    expect(isSeverity('')).toBe(false);
  });

  it('tones a side that never reported as unknown, never ok', () => {
    expect(freshnessTone('reporting')).toBe('ok');
    expect(freshnessTone('observed')).toBe('ok');
    expect(freshnessTone('stale')).toBe('warn');
    expect(freshnessTone('never')).toBe('unknown');
    expect(freshnessTone('')).toBe('unknown');
  });
});
