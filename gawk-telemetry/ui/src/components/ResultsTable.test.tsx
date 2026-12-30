// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { QueryResult } from '../api/types.ts';
import { ResultsTable } from './ResultsTable.tsx';

// The SQL console's result grid (docs/86 TU10) and the resizable-column
// furniture it shares with every table (TU2): a value that does not fit can
// still be read and copied, and the operator's widths are theirs.

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  window.localStorage.clear();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  // jsdom tracks no real pointers, so capturing a synthetic one throws.
  vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function result(over: Partial<QueryResult> = {}): QueryResult {
  return {
    columns: ['session_id', 'fps', 'detail'],
    rows: [
      ['s-one', 59.9, { codec: 'h264', hw: true }],
      ['s-two', null, 'line one\nline two'],
    ],
    rowCount: 2,
    elapsedMs: 3,
    ...over,
  };
}

const grip = (label: string) => screen.getByRole('separator', { name: `Resize the ${label} column` });

describe('ResultsTable', () => {
  it('renders the columns and every row, with null said as null and objects as JSON', () => {
    render(<ResultsTable result={result()} />);
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(['session_id', 'fps', 'detail']);
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('59.9')).toBeTruthy();
    expect(within(rows[0]).getByText('{"codec":"h264","hw":true}')).toBeTruthy();
    expect(within(rows[1]).getByText('null')).toBeTruthy();
  });

  it('opens a multi-line cell on click with the whole value, and copies it', () => {
    render(<ResultsTable result={result()} />);
    fireEvent.click(screen.getByText(/line one/));
    const pop = screen.getByRole('dialog', { name: 'Full cell value' });
    expect(within(pop).getByText('detail · row 2')).toBeTruthy();
    expect(pop.querySelector('pre')?.textContent).toBe('line one\nline two');
    fireEvent.click(within(pop).getByRole('button', { name: 'copy' }));
    expect(writeText).toHaveBeenCalledWith('line one\nline two');
    fireEvent.click(within(pop).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens a long cell from the keyboard, pretty-prints an object, and closes on Escape', () => {
    render(<ResultsTable result={result()} />);
    const cell = screen.getByText('{"codec":"h264","hw":true}');
    // Long values are focusable — the keyboard path to the popover.
    expect(cell.getAttribute('tabindex')).toBe('0');
    expect(cell.getAttribute('title')).toBe('{"codec":"h264","hw":true}');
    fireEvent.keyDown(cell, { key: 'Enter' });
    const pop = screen.getByRole('dialog', { name: 'Full cell value' });
    expect(within(pop).getByText('detail · row 1')).toBeTruthy();
    expect(pop.querySelector('pre')?.textContent).toBe(JSON.stringify({ codec: 'h264', hw: true }, null, 2));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not open a short single-line cell that fits', () => {
    render(<ResultsTable result={result()} />);
    const cell = screen.getByText('s-one');
    expect(cell.getAttribute('tabindex')).toBeNull();
    fireEvent.click(cell);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes an open popover when a new result arrives', () => {
    const { rerender } = render(<ResultsTable result={result()} />);
    fireEvent.click(screen.getByText(/line one/));
    expect(screen.getByRole('dialog')).toBeTruthy();
    rerender(<ResultsTable result={result()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('gives the last column the remainder: no grip on it', () => {
    render(<ResultsTable result={result()} />);
    expect(grip('session_id')).toBeTruthy();
    expect(grip('fps')).toBeTruthy();
    expect(screen.queryByRole('separator', { name: 'Resize the detail column' })).toBeNull();
  });

  it('nudges a column with the arrow keys, names it in the footer, persists it and resets it', () => {
    render(<ResultsTable result={result()} />);
    expect(screen.getByText('column widths: fitted to content')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'reset widths' })).toBeNull();

    const g = grip('session_id');
    const before = Number(g.getAttribute('aria-valuenow'));
    fireEvent.keyDown(g, { key: 'ArrowRight' });
    expect(Number(grip('session_id').getAttribute('aria-valuenow'))).toBe(before + 16);
    fireEvent.keyDown(grip('session_id'), { key: 'ArrowLeft' });
    fireEvent.keyDown(grip('session_id'), { key: 'ArrowLeft' });
    expect(Number(grip('session_id').getAttribute('aria-valuenow'))).toBe(before - 16);

    expect(screen.getByText('column widths: fitted to content, session_id set by you')).toBeTruthy();
    const stored = JSON.parse(window.localStorage.getItem('gawk-telemetry.widths.sql:session_id,fps,detail') ?? '{}');
    expect(Object.values(stored)).toEqual([before - 16]);

    fireEvent.click(screen.getByRole('button', { name: 'reset widths' }));
    expect(Number(grip('session_id').getAttribute('aria-valuenow'))).toBe(before);
    expect(window.localStorage.getItem('gawk-telemetry.widths.sql:session_id,fps,detail')).toBeNull();
  });

  it('fits a column to its uncapped content on double-click or Enter', () => {
    const long = 'x'.repeat(120);
    render(<ResultsTable result={result({ rows: [[long, 1, 'a']] })} />);
    // Measured width is capped at 360 px; fitting ignores the cap.
    expect(Number(grip('session_id').getAttribute('aria-valuenow'))).toBe(360);
    fireEvent.doubleClick(grip('session_id'));
    const fitted = Number(grip('session_id').getAttribute('aria-valuenow'));
    expect(fitted).toBeGreaterThan(360);

    fireEvent.keyDown(grip('fps'), { key: 'ArrowRight' });
    fireEvent.keyDown(grip('fps'), { key: 'Enter' });
    expect(Number(grip('fps').getAttribute('aria-valuenow'))).toBe(64);
  });

  it('resizes by drag, showing the width it would set while dragging', () => {
    render(<ResultsTable result={result()} />);
    const g = grip('fps');
    const before = Number(g.getAttribute('aria-valuenow'));
    fireEvent.pointerDown(g, { clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(g, { clientX: 150, pointerId: 1 });
    expect(screen.getByText(`fps · ${before + 50} px — double-click to fit`)).toBeTruthy();
    fireEvent.pointerUp(g, { clientX: 160, pointerId: 1 });
    expect(screen.queryByText(/double-click to fit$/)).toBeNull();
    expect(Number(grip('fps').getAttribute('aria-valuenow'))).toBe(before + 60);

    // A cancelled drag puts the width back where it started.
    fireEvent.pointerDown(grip('fps'), { clientX: 0, pointerId: 2 });
    fireEvent.pointerMove(grip('fps'), { clientX: 200, pointerId: 2 });
    fireEvent.pointerCancel(grip('fps'), { pointerId: 2 });
    expect(Number(grip('fps').getAttribute('aria-valuenow'))).toBe(before + 60);
  });
});
