// @vitest-environment jsdom
//
// R99 (docs/102 D9, OB5): Create a new room. The room view is stubbed at its
// seam: this is about the target built from the key, the first state's
// hand-over (creator grant, armed code, the room's own address) and the way
// back without a key.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

// `views` is every render's props; `mounts` counts mounts, which is what
// re-dials (useRoomSession keys its dial on the target's content).
const { views, mounts } = vi.hoisted(() => ({ views: [] as Array<{ target: unknown; obsArmed?: boolean }>, mounts: { n: 0 } }));
vi.mock('../room/RoomScreen', async () => {
  const { useEffect } = await import('react');
  return {
    RoomView: (props: { target: unknown; obsArmed?: boolean }) => {
      views.push(props);
      useEffect(() => {
        mounts.n++;
      }, []);
      return null;
    },
  };
});

import { ObsRoomStarter } from './ObsRoomStarter';
import { parseObsKey, saveObsKey } from './key';
import { useRoomStore } from '../../state/roomStore';
import { useTransportStore } from '../../state/transportStore';
import { readGrant } from '../room/grantHandoff';
import { readObsArmed } from './obsRoom';
import { noteLocalRelay, resetSwitchForTest, setSwitchDepsForTest } from '../pop/switch';
import { OBS_ATTACH_RETRIES, OBS_ATTACH_RETRY_MS } from '../room/screen/useObsShare';
import type { RoomState } from '../../transport/wire';

const TOKEN = '0123456789abcdef0123456789abcdef';
const KEY = parseObsKey(`gawk1_K7Q2XM_${TOKEN}`)!;

beforeEach(() => {
  window.__GAWK_CONFIG__ = { whipGatewayUrl: 'https://whip.example', requirePublishSecret: false };
  localStorage.clear();
  sessionStorage.clear();
  views.length = 0;
  mounts.n = 0;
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
  // docs/76 §8: the mint presents the OBS key's token, a credential of home's.
  it('keeps the tab on its server until the room exists, retries included, then lets an offer move it', async () => {
    const LAN = 'https://192.168.1.20:4433';
    const probe = vi.fn(async () => ({ state: 'ok' as const, rttMs: 1, identity: null }));
    setSwitchDepsForTest({ probe, queryPermission: async () => 'granted' });
    try {
      saveObsKey(useTransportStore.getState().serverUrl, KEY);
      render(<ObsRoomStarter />);
      act(() => useRoomStore.setState({ status: 'error', errorKind: 'refused' }));
      noteLocalRelay(
        { kind: 'offer', offer: { handle: 'pop-uid-1', name: 'Party', validity: 3600, candidates: [{ url: LAN, hashes: [] }] } },
        'room',
      );
      await act(async () => {});
      expect(probe).not.toHaveBeenCalled();
      act(() =>
        useRoomStore.setState({
          status: 'joined',
          snapshot: { code: 'QW3ER4', creatorToken: new Uint8Array(16).fill(0xab) } as unknown as RoomState,
        }),
      );
      await waitFor(() => expect(useTransportStore.getState().serverUrl).toBe(LAN));
    } finally {
      useTransportStore.getState().clearOfferOverride();
      resetSwitchForTest();
    }
  });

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

  // Review round 1 on #991: the page creates on OBS's first live read, a
  // moment before the relay knows the broadcast (docs/102 D5), and the
  // relay answers an unknown broadcast's mint 404 before the upgrade,
  // which the browser sees as a refusal.
  it('retries a mint refused before its first state, a second apart, as a new mint', async () => {
    vi.useFakeTimers();
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    render(<ObsRoomStarter />);
    const first = views.at(-1)!.target;
    expect(mounts.n).toBe(1);
    act(() => useRoomStore.setState({ status: 'error', errorKind: 'refused' }));
    expect(screen.getByText('Creating the room…')).toBeTruthy();
    await act(async () => vi.advanceTimersByTime(OBS_ATTACH_RETRY_MS - 1));
    expect(mounts.n).toBe(1);
    await act(async () => vi.advanceTimersByTime(1));
    expect(mounts.n).toBe(2);
    expect(views.at(-1)!.target).toBe(first);
    vi.useRealTimers();
  });

  it('a mint that succeeds on a retry still hands over: the grant, the armed code, the address', async () => {
    vi.useFakeTimers();
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    render(<ObsRoomStarter />);
    act(() => useRoomStore.setState({ status: 'error', errorKind: 'refused' }));
    await act(async () => vi.advanceTimersByTime(OBS_ATTACH_RETRY_MS));
    expect(mounts.n).toBe(2);
    act(() =>
      useRoomStore.setState({
        status: 'joined',
        snapshot: { code: 'QW3ER4', creatorToken: new Uint8Array(16).fill(0xab) } as unknown as RoomState,
      }),
    );
    expect(readGrant('QW3ER4')).toEqual({ kind: 'creator', tokenHex: 'ab'.repeat(16) });
    expect(readObsArmed('QW3ER4')).toBe(true);
    expect(window.location.hash).toBe('#/room/QW3ER4');
    vi.useRealTimers();
  });

  it('gives up after the retries, leaving the room view’s own error card', async () => {
    vi.useFakeTimers();
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    render(<ObsRoomStarter />);
    for (let i = 0; i < OBS_ATTACH_RETRIES; i++) {
      act(() => useRoomStore.setState({ status: 'error', errorKind: 'refused' }));
      await act(async () => vi.advanceTimersByTime(OBS_ATTACH_RETRY_MS));
      act(() => useRoomStore.setState({ status: 'connecting', errorKind: null }));
    }
    expect(mounts.n).toBe(OBS_ATTACH_RETRIES + 1);
    act(() => useRoomStore.setState({ status: 'error', errorKind: 'refused' }));
    await act(async () => vi.advanceTimersByTime(OBS_ATTACH_RETRY_MS * 2));
    expect(screen.queryByText('Creating the room…')).toBeNull();
    expect(mounts.n).toBe(OBS_ATTACH_RETRIES + 1);
    vi.useRealTimers();
  });

  it('does not retry other failures', async () => {
    vi.useFakeTimers();
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    render(<ObsRoomStarter />);
    act(() => useRoomStore.setState({ status: 'error', errorKind: 'full' }));
    await act(async () => vi.advanceTimersByTime(OBS_ATTACH_RETRY_MS * 2));
    expect(mounts.n).toBe(1);
    vi.useRealTimers();
  });

  it('without a key there is nothing to mint from: back to the OBS page', () => {
    const replace = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, pathname: '/', search: '', replace } as Location);
    render(<ObsRoomStarter />);
    expect(views).toHaveLength(0);
    expect(replace).toHaveBeenCalledWith('/#/broadcast/obs');
  });
});
