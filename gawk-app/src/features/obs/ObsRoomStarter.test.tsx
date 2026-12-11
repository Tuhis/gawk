// @vitest-environment jsdom
//
// R99 (docs/102 D9, OB5): Create a new room. The room view is stubbed at its
// seam: this is about the target built from the key, the first state's
// hand-over (creator grant, armed code, the room's own address) and the way
// back without a key.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

const { views } = vi.hoisted(() => ({ views: [] as Array<{ target: unknown; obsArmed?: boolean }> }));
vi.mock('../room/RoomScreen', () => ({
  RoomView: (props: { target: unknown; obsArmed?: boolean }) => {
    views.push(props);
    return null;
  },
}));

import { ObsRoomStarter } from './ObsRoomStarter';
import { parseObsKey, saveObsKey } from './key';
import { useRoomStore } from '../../state/roomStore';
import { useTransportStore } from '../../state/transportStore';
import { readGrant } from '../room/grantHandoff';
import { readObsArmed } from './obsRoom';
import type { RoomState } from '../../transport/wire';

const TOKEN = '0123456789abcdef0123456789abcdef';
const KEY = parseObsKey(`gawk1_K7Q2XM_${TOKEN}`)!;

beforeEach(() => {
  window.__GAWK_CONFIG__ = { whipGatewayUrl: 'https://whip.example', requirePublishSecret: false };
  localStorage.clear();
  sessionStorage.clear();
  views.length = 0;
  useTransportStore.getState().setSessionOverride(null);
  useRoomStore.getState().reset();
  window.history.replaceState(null, '', '/#/broadcast/obs/room');
});
afterEach(() => {
  cleanup();
  delete window.__GAWK_CONFIG__;
  vi.restoreAllMocks();
});

describe('ObsRoomStarter (R99)', () => {
  it('mints from the key’s broadcast, armed, under the remembered name', () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    localStorage.setItem('gawk:nickname', 'Sami');
    render(<ObsRoomStarter />);
    expect(views.at(-1)).toEqual({
      target: { kind: 'mint', broadcastId: 'K7Q2XM', resumeTokenHex: TOKEN, label: 'Sami' },
      obsArmed: true,
    });
  });

  it('on the first state: the creator grant, the armed code and the room’s own address', () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    render(<ObsRoomStarter />);
    act(() =>
      useRoomStore.setState({
        status: 'joined',
        snapshot: { code: 'QW3ER4', creatorToken: new Uint8Array(16).fill(0xab) } as unknown as RoomState,
      }),
    );
    expect(readGrant('QW3ER4')).toEqual({ kind: 'creator', tokenHex: 'ab'.repeat(16) });
    expect(readObsArmed('QW3ER4')).toBe(true);
    expect(window.location.hash).toBe('#/room/QW3ER4');
  });

  it('without a key there is nothing to mint from: back to the OBS page', () => {
    const replace = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, pathname: '/', search: '', replace } as Location);
    render(<ObsRoomStarter />);
    expect(views).toHaveLength(0);
    expect(replace).toHaveBeenCalledWith('/#/broadcast/obs');
  });
});
