import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// PR #905 review: the viewer header is click-through (pointer-events: none,
// which children inherit), so the code chip, now a button, never got the
// click. jsdom ignores CSS, so this reads the stylesheet.
describe('viewer header hit-testing', () => {
  const css = readFileSync(resolve(__dirname, 'viewer.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (selector: string) => {
    const esc = selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&').replace(/\s+/g, '\\s*');
    return css.match(new RegExp(`(?:^|\\})\\s*${esc}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
  };

  it('lets the header buttons take clicks, and nothing else in it', () => {
    expect(rule('.header')).toMatch(/pointer-events:\s*none/);
    expect(rule('.status > button')).toMatch(/pointer-events:\s*auto/);
  });

  it('takes no clicks while the header is faded out', () => {
    expect(rule('.headerHidden .status > button')).toMatch(/pointer-events:\s*none/);
  });
});
