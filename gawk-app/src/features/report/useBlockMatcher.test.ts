// @vitest-environment jsdom
// R100 (docs/103 D17): blocks are kept under the home server, so a tab that
// follows a party's local relay (R74) keeps applying them, and a block made
// there still applies at home.

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useTransportStore } from '../../state/transportStore';
import { serverKey, useBlockStore } from './blockStore';
import { useBlockMatcher } from './useBlockMatcher';

const LAN = 'https://192.168.1.20:4433';

beforeEach(() => {
  localStorage.clear();
  useBlockStore.getState().reload();
  useTransportStore.getState().clearOfferOverride();
});
afterEach(() => useTransportStore.getState().clearOfferOverride());

describe('the block key while on a local relay (R74)', () => {
  it('a block made at home holds after following an offer, and the reverse', () => {
    const home = serverKey(useTransportStore.getState().serverUrl);
    useBlockStore.getState().block({ server: home, kind: 'stream', broadcastIds: ['AB2CD3'], nickname: '' });
    const { result } = renderHook(() => useBlockMatcher(null));
    expect(result.current.stream('AB2CD3')).toBe(true);

    act(() => useTransportStore.getState().setOfferOverride(LAN, [], 'pop-uid-1', 'Assembly 2026'));
    expect(serverKey(useTransportStore.getState().serverUrl)).toBe(serverKey(LAN));
    expect(result.current.server).toBe(home);
    expect(result.current.stream('AB2CD3')).toBe(true);

    // Blocked while on the local relay: filed under home, so it holds there.
    act(() => {
      useBlockStore.getState().block({ server: result.current.server, kind: 'stream', broadcastIds: ['EF4GH5'], nickname: '' });
    });
    act(() => useTransportStore.getState().clearOfferOverride());
    expect(result.current.stream('EF4GH5')).toBe(true);
  });
});
