// @vitest-environment jsdom
//
// Review of #965 round 1, finding 7: knock IDs come from the home pod's
// memory, so a re-homed room numbers knocks from 1 again. A knock answered
// before the move must not hide a new knock that reuses its ID, nor keep it
// from chiming.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const chime = vi.hoisted(() => ({ plays: 0 }));
vi.mock('./knockChime', async (importActual) => ({
  ...(await importActual<typeof import('./knockChime')>()),
  playKnockChime: () => {
    chime.plays++;
  },
}));

import { useAdmission } from './useAdmission';
import { useRoomStore } from '../../../state/roomStore';
import type { RoomKnockEntry } from '../../../transport/wire';

const knock = (knockId: number, nickname: string): RoomKnockEntry => ({ knockId, flags: 0, waited: 0, nickname });

afterEach(() => {
  chime.plays = 0;
  useRoomStore.setState({ knocks: [], askToJoin: null });
});

describe('useAdmission across a re-home (finding 7)', () => {
  it('a knock answered before the move does not hide or silence a new one with its ID', () => {
    const commands = { admit: () => true, decline: () => true, setAskToJoin: () => true };
    const { result } = renderHook(() =>
      useAdmission({
        commandsRef: { current: commands as never },
        mixerRef: { current: null },
      }),
    );
    act(() => useRoomStore.setState({ askToJoin: { on: true, keeper: true }, knocks: [knock(1, 'Mikko')] }));
    expect(chime.plays).toBe(1);
    act(() => result.current.letIn(1));
    expect(result.current.knocks).toHaveLength(0);
    // The room moves: its new state clears the list, and the new home's
    // first knock is ID 1 again.
    act(() => useRoomStore.setState({ knocks: [] }));
    act(() => useRoomStore.setState({ knocks: [knock(1, 'Carol')] }));
    expect(result.current.knocks.map((k) => k.nickname)).toEqual(['Carol']);
    expect(chime.plays).toBe(2);
  });
});
