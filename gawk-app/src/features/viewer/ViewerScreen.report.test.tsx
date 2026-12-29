// @vitest-environment jsdom
//
// R100 (docs/103 §5.4, §5.6, D18, D19): Report and Block in the standalone
// player. ViewerSession is mocked: the test drives the relay identity and
// answers the report on the session's own stream.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { sessions, FakeViewerSession } = vi.hoisted(() => {
  interface Cbs {
    onConnected: () => void;
    onEnded: (reason: 'normal' | 'moderated') => void;
    onRelayIdentity?: (identity: { serverVersion: string; name: string; notices?: number; termsUrl?: string }) => void;
  }
  class FakeViewerSession {
    cbs: Cbs;
    url: string;
    reports: Uint8Array[] = [];
    answer: Uint8Array | null = null;
    constructor(url: string, _id: string, _opts: unknown, cbs: Cbs) {
      this.cbs = cbs;
      this.url = url;
      sessions.push(this);
    }
    async start(): Promise<void> {}
    async stop(): Promise<void> {
      this.cbs.onEnded('normal');
    }
    sendReport(report: Uint8Array): Promise<Uint8Array | null> {
      this.reports.push(report);
      return Promise.resolve(this.answer);
    }
  }
  const sessions: FakeViewerSession[] = [];
  return { sessions, FakeViewerSession };
});
vi.mock('../../transport/viewer-session', () => ({
  ViewerSession: FakeViewerSession,
  RECONNECT_MAX_ATTEMPTS: 10,
}));

import { ViewerScreen } from './ViewerScreen';
import { useBlockStore } from '../report/blockStore';
import { useTransportStore } from '../../state/transportStore';
import {
  RELAY_NOTICE_REPORTS,
  RELAY_NOTICE_SCREENING,
  REPORT_CATEGORY_SEXUAL,
  encodeReportAck,
  parseReport,
} from '../../transport/wire';

const tap = (el: Element) => {
  fireEvent.pointerDown(el);
  fireEvent.click(el);
};

async function watch() {
  render(<ViewerScreen broadcastId="AB2CD3" />);
  await waitFor(() => expect(sessions).toHaveLength(1));
  act(() => sessions[0].cbs.onConnected());
}

function menuLabels(): string[] {
  tap(screen.getByLabelText('More options'));
  const labels = [...screen.getByRole('menu').querySelectorAll('button')].map((b) => b.textContent ?? '');
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  return labels;
}

beforeEach(() => {
  sessions.length = 0;
  localStorage.clear();
  useBlockStore.getState().reload();
  window.location.hash = '';
});
afterEach(cleanup);

describe('Report in the standalone player (D19)', () => {
  it('is absent with no identity, and with an identity without the reports bit; Block is always there', async () => {
    await watch();
    expect(menuLabels()).not.toContain('Report stream…');
    expect(menuLabels()).toContain('Block stream…');
    act(() => sessions[0].cbs.onRelayIdentity?.({ serverVersion: '1', name: '', notices: RELAY_NOTICE_SCREENING }));
    expect(menuLabels()).not.toContain('Report stream…');
  });

  it('with the bit, reports on the session’s own stream and thanks on the ack', async () => {
    await watch();
    act(() => sessions[0].cbs.onRelayIdentity?.({ serverVersion: '1', name: '', notices: RELAY_NOTICE_REPORTS }));
    sessions[0].answer = encodeReportAck();
    tap(screen.getByLabelText('More options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Report stream…' }));
    expect(screen.getByRole('heading', { name: 'Report this stream' })).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Sexual content'));
    fireEvent.change(screen.getByLabelText(/Add a note/), { target: { value: 'not ok' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    expect(sessions[0].reports).toHaveLength(1);
    expect(parseReport(sessions[0].reports[0])).toEqual({ category: REPORT_CATEGORY_SEXUAL, note: 'not ok' });
    expect(screen.getByText(/^Thanks\. The operator of .* will review this\.$/)).toBeTruthy();
  });

  it('a session with no answer says the report couldn’t be sent', async () => {
    await watch();
    act(() => sessions[0].cbs.onRelayIdentity?.({ serverVersion: '1', name: '', notices: RELAY_NOTICE_REPORTS }));
    tap(screen.getByLabelText('More options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Report stream…' }));
    fireEvent.click(screen.getByLabelText('Something else'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    expect(screen.getByRole('alert').textContent).toMatch(/^This report couldn't be sent\./);
  });
});

describe('Block in the standalone player (D18)', () => {
  it('blocking shows the card instead of the player, survives a reload, and Unblock plays again', async () => {
    await watch();
    tap(screen.getByLabelText('More options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Block stream…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Block' }));
    await waitFor(() => expect(screen.getByTestId('blocked-stream')).toBeTruthy());
    expect(screen.getByText('You blocked this stream')).toBeTruthy();
    const entry = useBlockStore.getState().entries[0];
    expect(entry.server).toBe(new URL(useTransportStore.getState().serverUrl).origin);

    // A reload: a new mount of the stream reads the stored list and never
    // dials it.
    cleanup();
    sessions.length = 0;
    useBlockStore.setState({ entries: [] });
    useBlockStore.getState().reload();
    render(<ViewerScreen broadcastId="AB2CD3" />);
    expect(screen.getByTestId('blocked-stream')).toBeTruthy();
    await act(async () => {});
    expect(sessions).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Unblock' }));
    await waitFor(() => expect(sessions).toHaveLength(1));
    expect(useBlockStore.getState().entries).toEqual([]);
  });
});
