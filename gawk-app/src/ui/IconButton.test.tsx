// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen } from '@testing-library/react';
import { IconButton } from './IconButton';
import styles from './IconButton.module.css';

describe('IconButton', () => {
  it('marks a danger button with the shared danger class', () => {
    render(
      <>
        <IconButton label="Leave" tone="danger">x</IconButton>
        <IconButton label="Stats">y</IconButton>
      </>,
    );
    expect(screen.getByRole('button', { name: 'Leave' }).classList.contains(styles.danger)).toBe(true);
    expect(screen.getByRole('button', { name: 'Stats' }).classList.contains(styles.danger)).toBe(false);
  });

  // F6: a screen's own `.stopBtn { color: var(--danger) }` tied with
  // `.iconBtn` on specificity, so stylesheet order decided whether it was
  // red. The danger rule must live in this file, after `.iconBtn`, and be
  // more specific than it.
  it('defines danger after the base rule, so the colour always wins', () => {
    const css = readFileSync(resolve(__dirname, 'IconButton.module.css'), 'utf8');
    const base = css.indexOf('.iconBtn {');
    const danger = css.indexOf('.iconBtn.danger {');
    expect(base).toBeGreaterThanOrEqual(0);
    expect(danger).toBeGreaterThan(base);
    expect(css).toMatch(/\.iconBtn\.danger:hover:not\(:disabled\)\s*\{/);
  });
});
