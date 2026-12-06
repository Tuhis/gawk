// @vitest-environment jsdom
// StagePeople's own measuring (R89 CM10): Focus places faces in the stage's
// coordinates, so it must measure `.people`, not the window, even when the
// root only mounts after the component did (an empty column first).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { StagePeople } from './StagePeople';
import type { RowCell } from './screensRow';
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

// R91 CL13 (docs/95 D8): under several screens each tile is placed in the box
// screensRow.ts worked out, and the row has as many places as it has boxes.
describe('StagePeople as a row under the screens', () => {
  const cell = (x: number, over: Partial<RowCell> = {}): RowCell => ({ x, y: 361, w: 200, h: 439, edgeBottom: true, selfCut: 0, tagLeft: false, ...over });
  const three = [cell(0), cell(202), cell(404, { selfCut: 108, tagLeft: true })];
  const row = (n: number, cells: readonly RowCell[] | null, over: Partial<StagePerson> = {}) => ({
    ...props(Array.from({ length: n }, (_, i) => ({ person: { ...person, ...over, key: `p${i + 1}`, participantId: i + 1, name: `P${i + 1}` }, screen: false }))),
    shape: 'tiles' as const,
    focus: false,
    capacity: 99,
    row: cells,
  });
  const wrappers = () => screen.getAllByTestId('face-drag');
  const box = (w: HTMLElement) => [w.style.left, w.style.top, w.style.width, w.style.height].join(' ');

  it('puts each tile in its box, marks the root, and never makes a tile draggable', () => {
    render(<StagePeople {...row(3, three)} />);
    const root = screen.getByTestId('stage-people');
    expect(root.dataset.shape).toBe('tiles');
    expect(root.dataset.row).toBe('true');
    expect(wrappers().map(box)).toEqual(['0px 361px 200px 439px', '202px 361px 200px 439px', '404px 361px 200px 439px']);
    expect(wrappers().every((w) => w.dataset.cell === 'true' && w.dataset.free === undefined)).toBe(true);
    expect(screen.getAllByTestId('face').every((f) => f.dataset.kind === 'tile' && f.dataset.edgeBottom === 'true')).toBe(true);
    // No tile of the row is on the stage's top edge: the screens are.
    expect(screen.getAllByTestId('face').some((f) => f.dataset.edgeTop === 'true')).toBe(false);
  });

  it('the tile your circle stands over keeps its name clear of it, and its tag goes left', () => {
    render(<StagePeople {...row(3, three)} />);
    expect(wrappers().map((w) => w.style.getPropertyValue('--self-cut'))).toEqual(['0px', '0px', '108px']);
    expect(wrappers().map((w) => w.dataset.tagLeft)).toEqual([undefined, undefined, 'true']);
  });

  it('with more people than boxes the last box is "+N", and a speaker behind it takes the last tile', () => {
    const { rerender } = render(<StagePeople {...row(5, three)} />);
    expect(screen.getAllByTestId('face').map((f) => f.dataset.person)).toEqual(['p1', 'p2']);
    const more = screen.getByTestId('face-more');
    expect(more.textContent).toBe('+3');
    expect(more.dataset.kind).toBe('tile');
    expect(wrappers().map(box)).toEqual(['0px 361px 200px 439px', '202px 361px 200px 439px', '404px 361px 200px 439px']);
    expect(more.parentElement!.style.getPropertyValue('--self-cut')).toBe('108px');
    rerender(<StagePeople {...row(5, three)} isSpeaking={(p) => p.key === 'p5'} />);
    expect(screen.getAllByTestId('face').map((f) => f.dataset.person)).toEqual(['p1', 'p5']);
    // The boxes are the same three: nothing moved.
    expect(wrappers().map(box)).toEqual(['0px 361px 200px 439px', '202px 361px 200px 439px', '404px 361px 200px 439px']);
  });

  it('nothing moves or resizes when someone speaks: an outline and a green name', () => {
    const { rerender } = render(<StagePeople {...row(3, three)} />);
    const quiet = wrappers().map(box);
    rerender(<StagePeople {...row(3, three)} isSpeaking={(p) => p.key === 'p2'} />);
    expect(wrappers().map(box)).toEqual(quiet);
    expect(screen.getAllByTestId('face').map((f) => f.dataset.speaking)).toEqual(['false', 'true', 'false']);
  });

  it('someone listening carries the Listening tag, and a camera that is off is an initial', () => {
    const voice = { session: 5, label: 'P1', you: false, mumble: false, muted: true, deafened: false, serverMuted: false, listening: true };
    render(<StagePeople {...row(1, [cell(0)], { voice } as Partial<StagePerson>)} />);
    expect(screen.getByTestId('face-listening').textContent).toBe('Listening');
    expect(screen.getByTestId('face').dataset.video).toBe('false');
    expect(screen.getByTestId('face').textContent).toContain('P');
  });

  it('until the stage is measured every tile waits with no size, and keeps its element', () => {
    const { rerender } = render(<StagePeople {...row(2, null)} />);
    const before = screen.getAllByTestId('face');
    expect(wrappers().map(box)).toEqual(['0px 0px 0px 0px', '0px 0px 0px 0px']);
    rerender(<StagePeople {...row(2, three.slice(0, 2))} />);
    expect(screen.getAllByTestId('face')).toEqual(before);
    expect(wrappers().map(box)).toEqual(['0px 361px 200px 439px', '202px 361px 200px 439px']);
  });
});
