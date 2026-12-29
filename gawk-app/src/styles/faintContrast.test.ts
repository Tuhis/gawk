// UX review 2026-12-29: --faint carried hints and footer links at 3.4:1,
// under WCAG AA's 4.5:1 for small text.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, 'global.css'), 'utf8');
const token = (name: string) => {
  const hex = new RegExp(`--${name}: #([0-9a-f]{6});`).exec(css)![1];
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
};
const luminance = (rgb: number[]) => {
  const [r, g, b] = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(token(a)), luminance(token(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('the quietest text', () => {
  it.each(['bg', 'surface-1', 'surface-2'])('reads on --%s at 4.5:1 or better', (surface) => {
    expect(contrast('faint', surface)).toBeGreaterThanOrEqual(4.5);
  });
  it('is still quieter than --muted', () => {
    expect(contrast('faint', 'bg')).toBeLessThan(contrast('muted', 'bg'));
  });
});
