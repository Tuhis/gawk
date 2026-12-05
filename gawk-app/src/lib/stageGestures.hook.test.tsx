// @vitest-environment jsdom
//
// Review round 1 on #924 (findings 1, 4, 5): the stage's double tap counts
// only real taps on the bare stage, and the zoom never outlives its stage.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { useStageGestures } from './stageGestures';

afterEach(cleanup);

function Stage({ onDoubleTap, zoomable }: { onDoubleTap: () => void; zoomable: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const g = useStageGestures({ onDoubleTap, stageRef: ref, zoomable });
  return (
    <div ref={ref} data-testid="stage" data-scale={g.zoom.scale} {...g.handlers}>
      <div role="button" data-testid="thumb" tabIndex={0} />
    </div>
  );
}

type P = { id?: number; x?: number; y?: number; button?: number };
const down = (el: Element, { id = 1, x = 100, y = 100, button = 0 }: P = {}) =>
  fireEvent.pointerDown(el, { pointerId: id, clientX: x, clientY: y, button, pointerType: 'touch', isPrimary: id === 1 });
const move = (el: Element, { id = 1, x = 100, y = 100 }: P = {}) =>
  fireEvent.pointerMove(el, { pointerId: id, clientX: x, clientY: y, pointerType: 'touch' });
const up = (el: Element, { id = 1, x = 100, y = 100, button = 0 }: P = {}) =>
  fireEvent.pointerUp(el, { pointerId: id, clientX: x, clientY: y, button, pointerType: 'touch' });
const tap = (el: Element, p: P = {}) => {
  down(el, p);
  up(el, p);
};

describe('stage double tap', () => {
  it('two taps on the bare stage toggle once', () => {
    const onDoubleTap = vi.fn();
    render(<Stage onDoubleTap={onDoubleTap} zoomable={false} />);
    tap(screen.getByTestId('stage'));
    tap(screen.getByTestId('stage'));
    expect(onDoubleTap).toHaveBeenCalledTimes(1);
  });

  it('two taps on a role="button" thumbnail are the thumbnail’s', () => {
    const onDoubleTap = vi.fn();
    render(<Stage onDoubleTap={onDoubleTap} zoomable={false} />);
    tap(screen.getByTestId('thumb'));
    tap(screen.getByTestId('thumb'));
    expect(onDoubleTap).not.toHaveBeenCalled();
  });

  it('a drag that ends where a tap landed is not a second tap', () => {
    const onDoubleTap = vi.fn();
    render(<Stage onDoubleTap={onDoubleTap} zoomable={false} />);
    const stage = screen.getByTestId('stage');
    tap(stage);
    down(stage, { x: 250 });
    up(stage, { x: 100 });
    expect(onDoubleTap).not.toHaveBeenCalled();
  });

  it('a non-primary button never counts', () => {
    const onDoubleTap = vi.fn();
    render(<Stage onDoubleTap={onDoubleTap} zoomable={false} />);
    const stage = screen.getByTestId('stage');
    tap(stage, { button: 2 });
    tap(stage);
    expect(onDoubleTap).not.toHaveBeenCalled();
  });
});

describe('stage zoom', () => {
  it('goes back to 1× when the stage stops being zoomable', () => {
    const { rerender } = render(<Stage onDoubleTap={() => {}} zoomable />);
    const stage = screen.getByTestId('stage');
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({ width: 400, height: 300 } as DOMRect);
    down(stage, { id: 1, x: 150 });
    down(stage, { id: 2, x: 250 });
    move(stage, { id: 1, x: 100 });
    move(stage, { id: 2, x: 300 });
    up(stage, { id: 2, x: 300 });
    up(stage, { id: 1, x: 100 });
    expect(Number(stage.dataset.scale)).toBeGreaterThan(1);
    rerender(<Stage onDoubleTap={() => {}} zoomable={false} />);
    expect(stage.dataset.scale).toBe('1');
  });

  // Review round 2 on #924 (finding 2): a pinch still in progress when the
  // stage stops being zoomable does not zoom it again.
  it('a pinch in progress stops when the stage stops being zoomable', () => {
    const { rerender } = render(<Stage onDoubleTap={() => {}} zoomable />);
    const stage = screen.getByTestId('stage');
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({ width: 400, height: 300 } as DOMRect);
    down(stage, { id: 1, x: 150 });
    down(stage, { id: 2, x: 250 });
    move(stage, { id: 1, x: 120 });
    rerender(<Stage onDoubleTap={() => {}} zoomable={false} />);
    move(stage, { id: 1, x: 60 });
    move(stage, { id: 2, x: 340 });
    expect(stage.dataset.scale).toBe('1');
  });
});

