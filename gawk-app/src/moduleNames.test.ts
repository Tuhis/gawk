// Windows and macOS don't tell `stagePeople.ts` from `StagePeople.tsx` when
// an import leaves the extension out: './StagePeople' finds the .ts, and the
// dev server serves a blank page. Linux, and so CI, never notices.
import { readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

it('no two modules differ only by the case of their name', () => {
  const seen = new Map<string, string>();
  const clashes: string[] = [];
  for (const path of readdirSync(__dirname, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(path)) continue;
    const key = path.replace(/\.tsx?$/, '').toLowerCase();
    const other = seen.get(key);
    if (other) clashes.push(`${other} and ${path}`);
    seen.set(key, path);
  }
  expect(clashes).toEqual([]);
});
