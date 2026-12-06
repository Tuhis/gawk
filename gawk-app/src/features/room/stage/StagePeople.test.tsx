// @vitest-environment jsdom
// StagePeople's own measuring (R89 CM10): Focus places faces in the stage's
// coordinates, so it must measure `.people`, not the window, even when the
// root only mounts after the component did (an empty column first).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { StagePeople } from './StagePeople';
import { screenFacesPlan } from './screenFaces';
import { BUBBLE_PX, type ColumnFace, type StagePerson } from './stagePeople';

const person: StagePerson = {
  key: 'p1',
  participantId: 1,
  name: 'Aino',
  you: false,
  mumble: false,
  camera: false,
  voice: null,
  streamIds: [],
};

const props = (faces: ColumnFace[]) => ({
  faces,
  shape: 'bubbles' as const,
  focus: true,
  side: 'left' as const,
  panel: false,
  capacity: 6,
  bubblePx: BUBBLE_PX,
  spots: [],
  thumbs: 0,
  bottomBand: 96,
  onSpot: () => {},
  isSpeaking: () => false,
  canPlay: () => false,
  hasMenu: () => false,
  onMenu: () => {},
  onMore: () => {},
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('StagePeople in Focus', () => {
  it('observes its own root once it mounts, also after an empty column', () => {
    const observed: Element[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(el: Element) {
          observed.push(el);
        }
        disconnect() {}
      },
    );
    const { rerender } = render(<StagePeople {...props([])} />);
    expect(screen.queryByTestId('stage-people')).toBeNull();
    rerender(<StagePeople {...props([{ person, screen: false }])} />);
    expect(observed).toContain(screen.getByTestId('stage-people'));
  });

  // docs/95 OD6, D9: nothing changes size or place when someone speaks.
  it('gives every face of the column the same box, speaking or not, and marks nobody large', () => {
    vi.stubGlobal('innerWidth', 1200);
    vi.stubGlobal('innerHeight', 800);
    const faces: ColumnFace[] = [1, 2, 3].map((n) => ({ person: { ...person, key: `p${n}`, participantId: n, name: `P${n}` }, screen: false }));
    const boxes = () =>
      screen.getAllByTestId('face').map((f) => {
        const w = f.parentElement!;
        return [w.style.left, w.style.top, w.style.width, w.style.height].join(' ');
      });
    const { rerender } = render(<StagePeople {...props(faces)} />);
    const quiet = boxes();
    expect(new Set(quiet.map((b) => b.split(' ').slice(2).join(' ')))).toEqual(new Set([`${BUBBLE_PX}px ${BUBBLE_PX}px`]));
    rerender(<StagePeople {...props(faces)} isSpeaking={(p) => p.key === 'p2'} />);
    expect(boxes()).toEqual(quiet);
    const all = screen.getAllByTestId('face');
    expect(all.map((f) => f.dataset.speaking)).toEqual(['false', 'true', 'false']);
    expect(all.some((f) => f.dataset.large !== undefined)).toBe(false);
    expect(screen.getByTestId('stage-people').style.getPropertyValue('--speaker-bubble')).toBe('');
  });
});

describe('StagePeople as tiles', () => {
  const tiles = (n: number) => ({
    ...props(Array.from({ length: n }, (_, i) => ({ person: { ...person, key: `p${i + 1}`, participantId: i + 1, name: `P${i + 1}` }, screen: false }))),
    shape: 'tiles' as const,
    focus: false,
    capacity: Number.POSITIVE_INFINITY,
  });
  const bottom = () => screen.getAllByTestId('face').map((f) => f.dataset.edgeBottom === 'true');

  // docs/95 OD3: the tiles reach the stage's bottom edge, so the bottom
  // row's name chips step above the footer and the call bar.
  it('marks the bottom row, whatever the count', () => {
    const { rerender } = render(<StagePeople {...tiles(1)} />);
    expect(bottom()).toEqual([true]);
    rerender(<StagePeople {...tiles(2)} />);
    expect(bottom()).toEqual([true, true]);
    rerender(<StagePeople {...tiles(3)} />);
    expect(bottom()).toEqual([false, false, true]);
    rerender(<StagePeople {...tiles(4)} />);
    expect(bottom()).toEqual([false, false, true, true]);
    rerender(<StagePeople {...tiles(7)} />);
    expect(bottom()).toEqual([false, false, false, false, false, false, true]);
  });

  // docs/95 OD15: a top-row tile's Listening tag steps below the header.
  it('marks the top row, and no circle of a column', () => {
    const top = () => screen.getAllByTestId('face').map((f) => f.dataset.edgeTop === 'true');
    const { rerender } = render(<StagePeople {...tiles(1)} />);
    expect(top()).toEqual([true]);
    rerender(<StagePeople {...tiles(3)} />);
    expect(top()).toEqual([true, true, false]);
    rerender(<StagePeople {...tiles(7)} />);
    expect(top()).toEqual([true, true, true, false, false, false, false]);
    rerender(<StagePeople {...props([{ person, screen: false }])} />);
    expect(top()).toEqual([false]);
  });
});

// R91 CL13 as revised (docs/95 OD17): beside several screens the bubbles
// nobody dragged stand where the plan says, and the plan says how many.
describe('StagePeople beside several screens', () => {
  // Two stacked screens with a 285 px band on either side.
  const plan = (height = 800) =>
    screenFacesPlan({
      width: 1280,
      height,
      screens: [
        { x: 285, y: 0, w: 709, h: height / 2 - 1 },
        { x: 285, y: height / 2 + 1, w: 709, h: height / 2 - 1 },
      ],
      bubble: BUBBLE_PX,
      gap: 22,
      topBand: 72,
      bottomBand: 136,
      side: 'left',
      self: null,
      sharers: [],
      labels: [],
      people: 4,
    })!;
  const beside = (n: number, height?: number) => ({
    ...props(Array.from({ length: n }, (_, i) => ({ person: { ...person, key: `p${i + 1}`, participantId: i + 1, name: `P${i + 1}` }, screen: false }))),
    focus: false,
    capacity: 99,
    screens: plan(height),
  });
  const boxes = () => screen.getAllByTestId('face-drag').map((w) => [parseFloat(w.style.left), parseFloat(w.style.top), parseFloat(w.style.width)]);

  it('bubbles in the band beside the screens, each a draggable place of its own', () => {
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('innerHeight', 800);
    render(<StagePeople {...beside(3)} />);
    const root = screen.getByTestId('stage-people');
    expect(root.dataset.shape).toBe('bubbles');
    expect(root.dataset.free).toBe('true');
    expect(screen.getAllByTestId('face').every((f) => f.dataset.kind === 'bubble')).toBe(true);
    for (const [x, , w] of boxes()) {
      expect(x).toBeCloseTo((285 - BUBBLE_PX) / 2, 3);
      expect(w).toBe(BUBBLE_PX);
    }
    expect(screen.getAllByTestId('face-drag').every((w) => w.dataset.free === 'true')).toBe(true);
  });

  it('the plan’s places are the limit: the last is "+N", and a speaker behind it takes the last bubble’s place without moving a box', () => {
    // 72 + 136 + two bubbles, a gap and a name chip.
    const short = 72 + 136 + 2 * BUBBLE_PX + 22 + 12;
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('innerHeight', short);
    const { rerender } = render(<StagePeople {...beside(4, short)} />);
    expect(screen.getAllByTestId('face').map((f) => f.dataset.person)).toEqual(['p1']);
    expect(screen.getByTestId('face-more').textContent).toBe('+3');
    const quiet = boxes();
    rerender(<StagePeople {...beside(4, short)} isSpeaking={(p) => p.key === 'p4'} />);
    expect(screen.getAllByTestId('face').map((f) => f.dataset.person)).toEqual(['p4']);
    expect(boxes()).toEqual(quiet);
  });

  it('nothing moves or resizes when someone speaks', () => {
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('innerHeight', 800);
    const { rerender } = render(<StagePeople {...beside(3)} />);
    const quiet = boxes();
    rerender(<StagePeople {...beside(3)} isSpeaking={(p) => p.key === 'p2'} />);
    expect(boxes()).toEqual(quiet);
    expect(screen.getAllByTestId('face').map((f) => f.dataset.speaking)).toEqual(['false', 'true', 'false']);
  });

  it('until the stage is measured the bubbles wait in the Focus column, and keep their elements', () => {
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('innerHeight', 800);
    const { rerender } = render(<StagePeople {...beside(2)} screens={null} />);
    const before = screen.getAllByTestId('face');
    expect(boxes().map((b) => b[0])).toEqual([24, 24]);
    rerender(<StagePeople {...beside(2)} />);
    expect(screen.getAllByTestId('face')).toEqual(before);
    expect(boxes()[0][0]).toBeCloseTo((285 - BUBBLE_PX) / 2, 3);
  });
});
