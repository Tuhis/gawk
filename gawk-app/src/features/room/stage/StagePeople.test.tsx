// @vitest-environment jsdom
// StagePeople's own measuring (R89 CM10): Focus places faces in the stage's
// coordinates, so it must measure `.people`, not the window, even when the
// root only mounts after the component did (an empty column first).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { StagePeople } from './StagePeople';
import { GUTTER_BUBBLE_SIZES, type ColumnFace, type StagePerson } from './stagePeople';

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
  sizes: GUTTER_BUBBLE_SIZES,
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
});
