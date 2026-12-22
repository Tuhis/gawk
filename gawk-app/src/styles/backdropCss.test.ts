// The drifting backdrops (`.bg`) bleed past the page on purpose (`inset:
// -25%`, blurred and drifting). Placed absolutely inside a page root that
// scrolls (`overflow: auto`), that bleed is scrollable overflow: on a phone
// the call lobby panned sideways by a quarter of the screen each way. Such a
// backdrop must be fixed to the viewport, which a scroller does not scroll.
// jsdom doesn't lay out, so this reads the stylesheets themselves.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname, '..');

function moduleSheets(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return moduleSheets(path);
    return e.name.endsWith('.module.css') ? [path] : [];
  });
}

// Every declaration a class sets, across all its exact top-level rules.
function declarations(css: string, cls: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /(?<=^|\})\s*([^{}@]+?)\s*\{([^{}]*)\}/g;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    if (!m[1].split(',').some((s) => s.trim() === `.${cls}`)) continue;
    for (const d of m[2].split(';')) {
      const i = d.indexOf(':');
      if (i > 0) out.set(d.slice(0, i).trim(), d.slice(i + 1).trim());
    }
  }
  return out;
}

const scrolls = (v: string | undefined) => v !== undefined && /\b(auto|scroll)\b/.test(v);

describe('page backdrops', () => {
  const pages = moduleSheets(SRC)
    .map((path) => ({ path, css: readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '') }))
    .map(({ path, css }) => ({ name: relative(SRC, path), root: declarations(css, 'root'), bg: declarations(css, 'bg') }))
    .filter(({ bg }) => /-\d/.test(bg.get('inset') ?? ''));

  it('finds the bleeding backdrops', () => {
    expect(pages.map((p) => p.name)).toContain(join('features', 'room', 'lobby', 'lobby.module.css'));
  });

  it.each(pages.map((p) => [p.name, p] as const))('%s: a backdrop never widens a scrolling root', (_, p) => {
    const rootScrolls = ['overflow', 'overflow-x', 'overflow-y'].some((k) => scrolls(p.root.get(k)));
    if (!rootScrolls) return;
    expect(p.bg.get('position')).toBe('fixed');
  });
});
