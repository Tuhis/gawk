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

// `source`: the stylesheet, or (for the rules below that name a selector
// exactly) the stylesheet without its comments, which otherwise run into the
// selector that follows them.
function rules(source: string = css): Rule[] {
  const out: Rule[] = [];
  const re = /(^|\n)([^{}\n/][^{}]*?)\s*\{([^}]*)\}/g;
  for (let m = re.exec(source); m; m = re.exec(source)) {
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

  // ---- R91 (docs/95 OD3, OD6, OD7, D9) ----

  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (selector: string) => {
    const found = rules(bare).filter((r) => r.selector === selector);
    expect(found, selector).toHaveLength(1);
    return found[0].body;
  };
  const decl = (body: string, prop: string) => {
    const m = new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+);`).exec(body);
    return m ? m[1].trim() : null;
  };

  it('the tiles reach the stage’s edges: no inset, a 2 px gap, as stream tiles have', () => {
    const list = rule(".people[data-shape='tiles'] .list");
    expect(decl(list, 'inset')).toBe('0');
    expect(decl(list, 'gap')).toBe('2px');
    for (const side of ['left', 'right', 'top', 'bottom', 'padding', 'margin']) expect(decl(list, side), side).toBeNull();
    // The stream grid it matches (room.module.css).
    const room = readFileSync(resolve(__dirname, '../room.module.css'), 'utf8');
    expect(/\.stage\[data-mode='grid'\]\s*\{[^}]*gap:\s*2px;/.test(room)).toBe(true);
  });

  it('a stage tile has square corners, over the tile rule’s own radius', () => {
    const square = ".people[data-shape='tiles'] .face[data-kind='tile'] .picture";
    expect(decl(rule(square), 'border-radius')).toBe('0');
    const all = rules(bare);
    const mine = all.find((r) => r.selector === square)!;
    const rounded = all.filter((r) => r !== mine && r.selector.endsWith(' .picture') && r.selector.includes("[data-kind='tile']") && /border-radius/.test(r.body));
    expect(rounded.length).toBeGreaterThan(0);
    for (const r of rounded) {
      const wins = specificity(square) > specificity(r.selector) || (specificity(square) === specificity(r.selector) && mine.at > r.at);
      expect(wins, `${square} loses to ${r.selector}`).toBe(true);
    }
  });

  it('a bottom-row tile’s name steps above the footer and the call bar, over the tile’s own place for it', () => {
    const edge = ".people[data-shape='tiles'] .face[data-kind='tile'][data-edge-bottom='true'] .name";
    expect(decl(rule(edge), 'bottom')).toBe('calc(var(--chrome-bottom, 4rem) + 0.6rem)');
    const all = rules(bare);
    expect(all.find((r) => r.selector === edge)).toBeDefined();
    const base = all.find((r) => r.selector === ".face[data-kind='tile'] .name")!;
    expect(decl(base.body, 'bottom')).toBe('10px');
    expect(specificity(edge)).toBeGreaterThan(specificity(base.selector));
  });

  it('no rule draws a face larger for speaking', () => {
    expect(bare).not.toMatch(/data-large/);
    expect(bare).not.toMatch(/--speaker-bubble/);
    // The column is one bubble wide.
    expect(decl(rule(".people[data-shape='bubbles'] .list"), 'width')).toBe('var(--bubble)');
  });

  it('your own circle sits in the bottom-right corner, steps left of an open panel, and takes no clicks', () => {
    const self = rule('.selfFace');
    expect(decl(self, 'position')).toBe('absolute');
    expect(decl(self, 'right')).toBe('var(--self-side, 16px)');
    // …and above the stack over the call bar where that reaches the corner.
    expect(decl(self, 'bottom')).toBe('calc(var(--self-bottom, 108px) + var(--self-lift, 0px))');
    expect(decl(self, 'pointer-events')).toBe('none');
    expect(decl(rule(".selfFace[data-panel='true']"), 'right')).toBe('calc(var(--panel-w, 340px) + var(--self-side, 16px))');
    // As the call bar's band does.
    expect(decl(rule(".barBand[data-panel='true']"), 'right')).toBe('var(--panel-w, 340px)');
    // Nothing fades it: no rule makes it transparent.
    expect(rules(bare).filter((r) => r.selector.includes('.selfFace') && /opacity/.test(r.body))).toEqual([]);
  });

  // ---- R91 CL13 (docs/95 D8): the row of tiles under several screens ----

  it('the row’s list is not a grid, and each of its tiles is a placed box its face fills', () => {
    const list = ".people[data-shape='tiles'][data-row='true'] .list";
    expect(decl(rule(list), 'display')).toBe('block');
    expect(specificity(list)).toBeGreaterThan(specificity(".people[data-shape='tiles'] .list"));
    const cell = ".drag[data-cell='true']";
    expect(decl(rule(cell), 'position')).toBe('absolute');
    expect(decl(rule(cell), 'display')).toBe('block');
    // The list covers the screens: neither it nor a tile's box takes a click.
    expect(decl(rule(cell), 'pointer-events')).toBe('none');
    expect(specificity(cell)).toBeGreaterThan(specificity('.drag'));
    const fill = rule(".drag[data-cell='true'] > .face");
    expect(decl(fill, 'width')).toBe('100%');
    expect(decl(fill, 'height')).toBe('100%');
    // Square corners and the bottom-row name: the stage tiles' own rules.
    expect(decl(rule(".drag[data-cell='true'] > .more[data-kind='tile']"), 'border-radius')).toBe('0');
  });

  it('the tile under your circle keeps its name and "+N" out from under it, and its tag goes left', () => {
    const name = ".drag[data-cell='true'] .face[data-kind='tile'] .name";
    expect(decl(rule(name), 'max-width')).toBe('calc(100% - 20px - var(--self-cut, 0px))');
    expect(specificity(name)).toBeGreaterThan(specificity(".face[data-kind='tile'] .name"));
    const tag = rule(".drag[data-cell='true'][data-tag-left='true'] .tag");
    expect(decl(tag, 'left')).toBe('10px');
    expect(decl(tag, 'right')).toBe('auto');
    expect(decl(rule(".drag[data-cell='true'] > .more[data-kind='tile']"), 'padding')).toBe('0 var(--self-cut, 0px) 0 0');
    // An initial stays out from behind the call bar, whether the bar shows
    // or not: the offset is the band's, not the fade's.
    expect(decl(rule(".drag[data-cell='true'] > .face[data-edge-bottom='true'] .initial"), 'translate')).toBe('0 calc(var(--chrome-bottom, 4rem) / -2)');
  });

  it('the hidden call bar is transparent and takes no pointer, as the hidden header', () => {
    const hidden = rule('.barHidden .bar');
    expect(decl(hidden, 'opacity')).toBe('0');
    expect(decl(hidden, 'pointer-events')).toBe('none');
    expect(decl(rule('.barHidden .bar *'), 'pointer-events')).toBe('none');
  });
});
