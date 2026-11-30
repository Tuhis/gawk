// The stage stylesheet's cascade (R89 CM10). jsdom doesn't resolve it, so a
// rule that loses to an older one passes every render test. In Focus the
// list must cover the whole stage, whichever side the column is on: the
// faces' boxes are in stage coordinates.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, 'stage.module.css'), 'utf8');

interface Rule {
  selector: string;
  body: string;
  at: number;
}

function rules(): Rule[] {
  const out: Rule[] = [];
  const re = /(^|\n)([^{}\n/][^{}]*?)\s*\{([^}]*)\}/g;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    for (const selector of m[2].split(',')) out.push({ selector: selector.trim(), body: m[3], at: m.index });
  }
  return out;
}

// Classes and attribute selectors only: the stylesheet uses no ids here.
const specificity = (selector: string) => (selector.match(/\.[\w-]+|\[[^\]]+\]/g) ?? []).length;

describe('stage stylesheet', () => {
  it("Focus's list covers the stage on either side, over every side rule", () => {
    const all = rules();
    const free = all.find((r) => r.selector.includes("[data-free='true']") && r.selector.endsWith(' .list'));
    expect(free).toBeDefined();
    expect(free!.body).toContain('inset: 0');
    const placing = all.filter(
      (r) => r !== free && r.selector.startsWith('.people') && r.selector.endsWith(' .list') && /\b(left|right|inset)\s*:/.test(r.body),
    );
    expect(placing.length).toBeGreaterThan(0);
    for (const r of placing) {
      const wins = specificity(free!.selector) > specificity(r.selector) ||
        (specificity(free!.selector) === specificity(r.selector) && free!.at > r.at);
      expect(wins, `${free!.selector} loses to ${r.selector}`).toBe(true);
    }
  });
});
