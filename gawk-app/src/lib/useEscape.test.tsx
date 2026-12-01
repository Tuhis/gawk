// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { useRef } from 'react';
import { useEscape } from './useEscape';
import { useDismiss } from './useDismiss';

afterEach(cleanup);

function Panel({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEscape(open, onClose);
  return null;
}

function Popover({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, true, onClose);
  return <div ref={ref} />;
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

  // PR #905 review: useDismiss listens on document, so it runs before this
  // window listener; it has to mark the Escape it used.
  it('leaves an Escape a useDismiss popover over the panel closed', () => {
    const panel = vi.fn();
    const popover = vi.fn();
    render(
      <>
        <Panel open onClose={panel} />
        <Popover onClose={popover} />
      </>,
    );
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(popover).toHaveBeenCalledOnce();
    expect(panel).not.toHaveBeenCalled();
  });
});
