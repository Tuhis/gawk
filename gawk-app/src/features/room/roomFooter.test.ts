import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// P4: voice sits in the room's footer row and must not fade with it — it is
// the visible sign that the mic is live. jsdom ignores CSS, so this reads the
// stylesheet.
describe('room footer fade', () => {
  const css = readFileSync(resolve(__dirname, 'room.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (selector: string) => {
    const esc = selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&').replace(/\s+/g, '\\s*');
    return css.match(new RegExp(`(?:^|\\})\\s*${esc}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
  };

  it('fades the footer’s groups and backdrop, not the footer itself', () => {
    expect(rule('.footerHidden')).not.toMatch(/opacity/);
    expect(rule('.footerHidden > .footerLeft,\n.footerHidden > .footerRight')).toMatch(/opacity:\s*0/);
  });

  it('keeps the voice slot visible and clickable while the footer is faded', () => {
    expect(rule('.footerHidden')).toMatch(/pointer-events:\s*none/);
    expect(rule('.footerHidden > .footerVoice')).toMatch(/pointer-events:\s*auto/);
  });

  // With voice inline, the footer is three columns and voice the middle one:
  // centred on the view while both sides fit, pushed off centre by a side
  // too wide for its half, and on its own row above when nothing fits.
  it('centres inline voice in a three-column footer', () => {
    expect(rule(".footer[data-voice='centre']")).toMatch(/grid-template-columns:\s*1fr\s+auto\s+1fr/);
    expect(rule(".footer[data-voice='centre'] > .footerVoice")).toMatch(/grid-column:\s*2/);
    expect(rule(".footer[data-voice='centre'] > .footerRight")).toMatch(/grid-column:\s*3/);
  });

  it('fades the invite chip with the chrome; the dock shrinks instead', () => {
    expect(rule('.footerHidden .footerFade')).toMatch(/opacity:\s*0/);
  });
});

