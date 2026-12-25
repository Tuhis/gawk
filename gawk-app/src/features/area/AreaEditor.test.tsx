// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AreaEditor, type AreaEditorMode } from './AreaEditor';
import { AreaVideo } from './AreaVideo';
import { rememberArea } from '../../state/lastArea';
import type { AreaChoice, AreaTarget } from '../../media/area';

const WIDE = { width: 5120, height: 1440 };
const stream = { getAudioTracks: () => [{}] } as unknown as MediaStream;
let source = { ...WIDE };

beforeEach(() => {
  localStorage.clear();
  source = { ...WIDE };
  const proto = HTMLVideoElement.prototype;
  Object.defineProperty(proto, 'videoWidth', { configurable: true, get: () => source.width });
  Object.defineProperty(proto, 'videoHeight', { configurable: true, get: () => source.height });
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { configurable: true, get: () => null, set: () => {} });
  HTMLMediaElement.prototype.play = () => Promise.resolve();
  Element.prototype.setPointerCapture = () => {};
  // The picture is drawn at a quarter of the screen's size, at (100, 50).
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 50, width: 1280, height: 360 } as DOMRect);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function open(mode: AreaEditorMode = 'start', current: AreaTarget | null = null) {
  const calls = { confirm: vi.fn<(t: AreaTarget) => void>(), cancel: vi.fn(), end: vi.fn() };
  render(
    <AreaEditor stream={stream} mode={mode} current={current} onConfirm={calls.confirm} onCancel={calls.cancel} onEnd={calls.end} />,
  );
  return calls;
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const picture = () => screen.getByTestId('area-picture');
const confirmed = (c: ReturnType<typeof open>) => c.confirm.mock.calls[0][0] as AreaChoice;
const drag = (el: Element, from: [number, number], to: [number, number], init: object = {}) => {
  fireEvent.pointerDown(el, { clientX: from[0], clientY: from[1], button: 0, ...init });
  fireEvent.pointerMove(picture(), { clientX: to[0], clientY: to[1], ...init });
  fireEvent.pointerUp(picture());
};

describe('AreaEditor (docs/105 D5)', () => {
  it('cannot go live without an area', () => {
    const c = open();
    expect(button('Go live').disabled).toBe(true);
    fireEvent.click(picture());
    fireEvent.click(button('Go live'));
    expect(c.confirm).not.toHaveBeenCalled();
  });

  it('draws one on the picture, in the screen’s own pixels', () => {
    const c = open();
    drag(picture(), [200, 100], [600, 300], { altKey: true });
    expect(screen.getByRole('status').textContent).toBe('1600 × 800');
    fireEvent.click(button('Go live'));
    expect(confirmed(c)).toEqual({
      rect: { left: 400 / 5120, top: 200 / 1440, width: 1600 / 5120, height: 800 / 1440 },
      source: WIDE,
    });
  });

  it('moves it by dragging and resizes it by a handle', () => {
    open('change', { rect: { left: 0.25, top: 0.25, width: 0.25, height: 0.5 }, source: WIDE });
    drag(screen.getByTestId('area'), [500, 200], [550, 210], { altKey: true });
    expect(parseFloat(screen.getByTestId('area').style.left)).toBeCloseTo((100 * 1480) / 5120, 3);
    expect(screen.getByRole('status').textContent).toBe('1280 × 720');
    drag(document.querySelector('[data-handle="e"]')!, [740, 200], [790, 200], { altKey: true });
    expect(screen.getByRole('status').textContent).toBe('1480 × 720');
  });

  it('works by keyboard alone', () => {
    const c = open();
    fireEvent.click(button('16:9 area'));
    const area = screen.getByTestId('area');
    expect(area.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(area, { key: 'ArrowRight' });
    fireEvent.keyDown(area, { key: 'ArrowLeft', shiftKey: true });
    fireEvent.click(button('Go live'));
    const { rect } = confirmed(c);
    expect(rect.left * 5120).toBeCloseTo(1300);
    expect(rect.width * 5120).toBeCloseTo(2540);
  });

  it('offers the last area of a screen of this shape, and applies it only on a click', () => {
    rememberArea({ rect: { left: 0, top: 0, width: 0.5, height: 1 }, source: { width: 2560, height: 720 } });
    open();
    expect(screen.queryByTestId('area')).toBeNull();
    fireEvent.click(button('Last area'));
    expect(screen.getByRole('status').textContent).toBe('2560 × 1440');
    cleanup();
    source = { width: 1920, height: 1080 };
    open();
    expect(screen.queryByRole('button', { name: 'Last area' })).toBeNull();
  });

  it('drops an area when the screen changes shape under the editor', () => {
    open('change', { rect: { left: 0, top: 0, width: 0.5, height: 1 }, source: WIDE });
    expect(button('Share this area').disabled).toBe(false);
    source = { width: 1920, height: 1080 };
    act(() => void document.querySelector('video')!.dispatchEvent(new Event('resize')));
    expect(screen.queryByTestId('area')).toBeNull();
    expect(button('Share this area').disabled).toBe(true);
  });

  it('Escape cancels, except when there is nothing to go back to', () => {
    const c = open('change');
    fireEvent.keyDown(screen.getByTestId('area-editor'), { key: 'Escape' });
    expect(c.cancel).toHaveBeenCalledTimes(1);
    cleanup();
    const n = open('needed');
    fireEvent.keyDown(screen.getByTestId('area-editor'), { key: 'Escape' });
    expect(n.cancel).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    fireEvent.click(button('Share the whole screen'));
    expect(n.confirm).toHaveBeenCalledWith('whole');
    fireEvent.click(button('Stop sharing'));
    expect(n.end).toHaveBeenCalled();
  });
});

describe('AreaVideo', () => {
  const crop = () => screen.getByTestId('own-crop');

  it('shows and reports only the area', () => {
    const onSize = vi.fn();
    const target = { rect: { left: 0.5, top: 0.5, width: 0.25, height: 0.5 }, source: WIDE };
    render(<AreaVideo stream={stream} target={target} onSize={onSize} testId="own" />);
    const video = screen.getByTestId('own');
    expect(crop().style.aspectRatio).toBe('1280 / 720');
    expect([video.style.width, video.style.height, video.style.left, video.style.top]).toEqual(['400%', '200%', '-200%', '-100%']);
    expect(onSize).toHaveBeenLastCalledWith(1280, 720);
  });

  it('shows nothing without a target that fits the screen', () => {
    const { rerender } = render(<AreaVideo stream={stream} target={null} testId="own" />);
    expect(crop().style.visibility).toBe('hidden');
    const old = { rect: { left: 0, top: 0, width: 0.5, height: 1 }, source: { width: 1920, height: 1080 } };
    rerender(<AreaVideo stream={stream} target={old} testId="own" />);
    expect(crop().style.visibility).toBe('hidden');
  });
});
