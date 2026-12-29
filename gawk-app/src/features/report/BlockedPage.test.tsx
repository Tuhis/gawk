// @vitest-environment jsdom
// R100 (docs/103 §5.6, OD24): #/blocked lists every block grouped by
// server, each with Unblock.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { BlockedPage } from './BlockedPage';
import { BLOCKED_KEY, useBlockStore } from './blockStore';

beforeEach(() => {
  localStorage.clear();
  useBlockStore.getState().reload();
});
afterEach(cleanup);

describe('BlockedPage', () => {
  it('says nobody is blocked when the list is empty', () => {
    render(<BlockedPage />);
    expect(screen.getByText('Nobody is blocked.')).toBeTruthy();
  });

  it('groups by server, names a stream without a label "Stream <code>", and unblocks', () => {
    const s = useBlockStore.getState();
    s.block({ server: 'https://a.test:4433', kind: 'person', broadcastIds: [], room: 'r', participantId: 3, nickname: 'Otso' });
    s.block({ server: 'https://b.test', kind: 'stream', broadcastIds: ['AB2CD3'], nickname: '' });
    render(<BlockedPage />);
    const a = screen.getByRole('region', { name: 'a.test:4433' });
    const b = screen.getByRole('region', { name: 'b.test' });
    expect(within(a).getByText('Otso')).toBeTruthy();
    expect(within(b).getByText('Stream AB2CD3')).toBeTruthy();
    fireEvent.click(within(a).getByRole('button', { name: 'Unblock Otso' }));
    expect(screen.queryByText('Otso')).toBeNull();
    expect(JSON.parse(localStorage.getItem(BLOCKED_KEY)!)).toHaveLength(1);
  });
});
