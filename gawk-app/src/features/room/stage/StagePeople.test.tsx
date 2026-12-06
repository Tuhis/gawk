// @vitest-environment jsdom
// StagePeople's own measuring (R89 CM10): Focus places faces in the stage's
// coordinates, so it must measure `.people`, not the window, even when the
// root only mounts after the component did (an empty column first).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { StagePeople } from './StagePeople';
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
