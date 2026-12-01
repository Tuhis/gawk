// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { useEscape } from './useEscape';

afterEach(cleanup);

function Panel({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEscape(open, onClose);
  return null;
}

const esc = () => fireEvent.keyDown(window, { key: 'Escape' });

describe('useEscape', () => {
  it('closes an open panel, and does nothing for a closed one', () => {
    const onClose = vi.fn();
    const { rerender } = render(<Panel open={false} onClose={onClose} />);
    esc();
    expect(onClose).not.toHaveBeenCalled();
    rerender(<Panel open onClose={onClose} />);
    esc();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes only the panel opened last', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(
      <>
        <Panel open onClose={first} />
        <Panel open={false} onClose={second} />
      </>,
    );
    rerender(
      <>
        <Panel open onClose={first} />
        <Panel open onClose={second} />
      </>,
    );
    esc();
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
  });

  it('leaves an Escape a popover already handled', () => {
    const onClose = vi.fn();
    render(<Panel open onClose={onClose} />);
    const e = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
    e.preventDefault();
    window.dispatchEvent(e);
    expect(onClose).not.toHaveBeenCalled();
  });
});
