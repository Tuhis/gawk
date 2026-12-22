import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// On a phone an open panel is a bottom sheet over 55vh, which leaves the
// stage less height than the header, the call bar and a centre card (Invite
// people, Nobody is streaming yet) need: the card ran under the header's
// pills and the call bar. While the sheet is open the card steps aside.
// jsdom ignores CSS, so this reads the stylesheet.
describe('room centre card under a phone sheet', () => {
  const css = readFileSync(resolve(__dirname, 'room.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  // The bodies of every `@media (max-width: 719px)` block (one level of
  // nesting: the rules inside).
  const phoneBlocks = (): string[] => {
    const out: string[] = [];
    const re = /@media \(max-width: 719px\)\s*\{/g;
    for (let m = re.exec(css); m; m = re.exec(css)) {
      let depth = 1;
      let i = re.lastIndex;
      for (; i < css.length && depth > 0; i++) {
        if (css[i] === '{') depth++;
        else if (css[i] === '}') depth--;
      }
      out.push(css.slice(re.lastIndex, i - 1));
    }
    return out;
  };

  it('hides the centre card while the sheet is open', () => {
    const blocks = phoneBlocks();
    expect(blocks.length).toBeGreaterThan(0);
    const bodies = blocks.flatMap((b) =>
      [...b.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((m) => m[1].split(',').some((s) => s.trim() === ".center[data-panel='true']"))
        .map((m) => m[2]),
    );
    expect(bodies.join(';')).toMatch(/display:\s*none/);
  });
});
