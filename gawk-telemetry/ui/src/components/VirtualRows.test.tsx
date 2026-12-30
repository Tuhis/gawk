// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VirtualRows } from './VirtualRows.tsx';

// UD12: a long list renders only the rows near the viewport, and asks for the
// next page once the visible window nears the end.

// jsdom lays nothing out; give the scroller the height it is styled with so
// the virtualizer has a viewport to fill.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return parseInt(this.style.height, 10) || 0;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const rows = (n: number) => Array.from({ length: n }, (_, i) => `row-${i}`);

function renderList(n: number, onEndReached?: () => void) {
  return render(
    <VirtualRows
      rows={rows(n)}
      rowHeight={20}
      height={200}
      ariaLabel="sessions"
      keyOf={(r) => r}
      renderRow={(r, i) => <span>{`${i}:${r}`}</span>}
      onEndReached={onEndReached}
    />,
  );
}

describe('VirtualRows', () => {
  it('renders the visible window plus overscan, not every row', () => {
    renderList(2000);
    const list = screen.getByRole('list', { name: 'sessions' });
    const items = within(list).getAllByRole('listitem');
    // 200 px / 20 px = 10 visible, +8 overscan below.
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThan(40);
    expect(items[0].textContent).toBe('0:row-0');
    // The spacer is as tall as every row would be, so the scrollbar is honest.
    expect((list.firstElementChild as HTMLElement).style.height).toBe(`${2000 * 20}px`);
  });

  it('asks for more when the window reaches the end of a short list', () => {
    const onEnd = vi.fn();
    renderList(12, onEnd);
    expect(onEnd).toHaveBeenCalled();
  });

  it('does not ask for more while the end is far away, or when there are no rows', () => {
    const onEnd = vi.fn();
    renderList(2000, onEnd);
    expect(onEnd).not.toHaveBeenCalled();
    cleanup();
    renderList(0, onEnd);
    expect(onEnd).not.toHaveBeenCalled();
  });
});
