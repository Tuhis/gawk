// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SqlEditor } from './SqlEditor.tsx';

// The SQL console's editor (docs/86 TU10): a native textarea over a
// highlighted copy of its text, line numbers beside it, ⌘/Ctrl+Enter runs.

afterEach(cleanup);

function gutterNumbers(container: HTMLElement): string[] {
  const gutter = container.querySelector('[aria-hidden]') as HTMLElement;
  return Array.from(gutter.children).map((c) => c.textContent ?? '');
}

describe('SqlEditor', () => {
  it('reports edits', () => {
    const onChange = vi.fn();
    render(<SqlEditor value="" onChange={onChange} onRun={() => {}} placeholder="SELECT …" />);
    const area = screen.getByRole('textbox', { name: 'SQL' });
    expect(area.getAttribute('placeholder')).toBe('SELECT …');
    fireEvent.change(area, { target: { value: 'SELECT 1' } });
    expect(onChange).toHaveBeenCalledWith('SELECT 1');
  });

  it('runs on Ctrl+Enter or ⌘+Enter, never on a bare Enter', () => {
    const onRun = vi.fn();
    render(<SqlEditor value="SELECT 1" onChange={() => {}} onRun={onRun} />);
    const area = screen.getByRole('textbox', { name: 'SQL' });
    fireEvent.keyDown(area, { key: 'Enter' });
    expect(onRun).not.toHaveBeenCalled();
    fireEvent.keyDown(area, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(area, { key: 'Enter', metaKey: true });
    expect(onRun).toHaveBeenCalledTimes(2);
  });

  it('numbers lines: at least seven, one spare below the text, at most twenty-four rows', () => {
    const { container, rerender } = render(<SqlEditor value="SELECT 1" onChange={() => {}} onRun={() => {}} />);
    expect(gutterNumbers(container)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    expect(screen.getByRole('textbox').getAttribute('rows')).toBe('7');

    const ten = Array.from({ length: 10 }, (_, i) => `-- ${i}`).join('\n');
    rerender(<SqlEditor value={ten} onChange={() => {}} onRun={() => {}} />);
    expect(gutterNumbers(container)).toHaveLength(11);

    const forty = Array.from({ length: 40 }, () => 'x').join('\n');
    rerender(<SqlEditor value={forty} onChange={() => {}} onRun={() => {}} />);
    // The box stops growing; the gutter still numbers every line.
    expect(screen.getByRole('textbox').getAttribute('rows')).toBe('24');
    expect(gutterNumbers(container)).toHaveLength(40);
  });

  it('draws the highlighted copy of exactly the text typed', () => {
    const { container } = render(<SqlEditor value={"SELECT 'a' FROM t"} onChange={() => {}} onRun={() => {}} />);
    const pre = container.querySelector('pre') as HTMLElement;
    expect(pre.textContent).toBe("SELECT 'a' FROM t\n");
    // Keywords and strings are marked up; plain text is not wrapped.
    expect(Array.from(pre.querySelectorAll('span')).map((s) => s.textContent)).toEqual(
      expect.arrayContaining(['SELECT', "'a'", 'FROM']),
    );
  });

  it('keeps the highlight and the gutter scrolled with the textarea', () => {
    const { container } = render(<SqlEditor value={'a\nb'} onChange={() => {}} onRun={() => {}} />);
    const area = screen.getByRole('textbox') as HTMLTextAreaElement;
    area.scrollTop = 40;
    area.scrollLeft = 12;
    fireEvent.scroll(area);
    const pre = container.querySelector('pre') as HTMLElement;
    const gutter = container.querySelector('[aria-hidden]') as HTMLElement;
    expect(pre.scrollTop).toBe(40);
    expect(pre.scrollLeft).toBe(12);
    expect(gutter.scrollTop).toBe(40);
  });
});
