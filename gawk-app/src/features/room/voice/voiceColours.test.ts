import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Audit F12 (P3): voice used the status green (--ok) as its brand colour —
// Join voice, the "In voice" pill, "connected". Green is a status: it may
// only mark someone speaking or a mic that is open or held. Active state
// uses the accent, and the actions use the shared Button variants.
describe('voice colours', () => {
  const css = readFileSync(resolve(__dirname, 'voice.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  it('uses --ok only for speaking, open or held state', () => {
    const offenders: string[] = [];
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = m[1].trim();
      if (!m[2].includes('var(--ok)')) continue;
      if (!/speaking|held|open|data-on/.test(selector)) offenders.push(selector);
    }
    expect(offenders).toEqual([]);
  });

  it('draws Leave voice with the shared danger Button, not its own rule', () => {
    expect(css).not.toMatch(/\.leaveBtn\s*\{/);
  });
});
