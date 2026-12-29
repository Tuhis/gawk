// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';

import type { ReportIncident, ReportsPage } from '../api/types.ts';
import { bodyOf, json, renderWithSession, stubSession } from '../testing/harness.tsx';
import type { ApiHandler } from '../testing/harness.tsx';
import { ReportsView } from './ReportsView.tsx';

// R100 (docs/103 §5.5): the Reports tab, at desktop width and at 390 px,
// where the decision panel is the R70 bottom bar showing one step's buttons.

function incident(over: Partial<ReportIncident> = {}): ReportIncident {
  return {
    id: 17,
    state: 'open',
    targetKind: 'person',
    broadcastIds: ['ABC234'],
    roomCode: 'r7k3mx',
    roomEpoch: 3,
    participantId: 4,
    targetNickname: 'Alice',
    categories: ['harassment', 'spam'],
    note: 'keeps shouting slurs',
    count: 3,
    reporters: 2,
    firstReportAt: '2026-12-24T10:00:00Z',
    lastReportAt: '2026-12-24T10:05:00Z',
    reminders: 1,
    live: true,
    removable: true,
    broadcasts: [{ id: 'ABC234', key: '9f2c41ab77de', live: true, watch: 'https://gawk.example/#/view/ABC234' }],
    links: { watch: 'https://gawk.example/#/view/ABC234', room: 'https://gawk.example/#/room/R7K3MX' },
    room: { live: true, displayCode: 'R7K3MX', present: true },
    reports: [
      {
        id: 41,
        category: 'harassment',
        note: 'keeps shouting slurs',
        targetKind: 'person',
        targetNickname: 'Alice',
        broadcastIds: ['ABC234'],
        voiceLive: true,
        reporterNickname: 'Bob',
        reporterHash: '3a7f09c2d41e88b0',
        pod: 'gawk-server-0',
        receivedAt: '2026-12-24T10:00:00Z',
      },
    ],
    ...over,
  };
}

function page(reports: ReportIncident[], status: Partial<ReportsPage['status']> = {}): ReportsPage {
  return { reports, status: { route: true, incidents: reports.length, hashKey: true, refused: 0, ...status } };
}

function setWidth(px: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: px });
  window.matchMedia = ((q: string) => ({
    matches: q.includes('max-width: 720px') ? px <= 720 : false,
    media: q,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function mount(handler: ApiHandler, detail = '') {
  const session = stubSession(handler);
  renderWithSession(<ReportsView detail={detail} killCooldownSeconds={600} refreshMs={0} />, session);
  return session;
}

/** A detail handler whose incident moves with the actions the view takes. */
function detailHandler(start: ReportIncident) {
  let current = start;
  const handler: ApiHandler = (path, init) => {
    if (init.method === 'POST') {
      if (path === 'api/v1/reports/17/acknowledge') current = { ...current, state: 'acknowledged' };
      if (path === 'api/v1/reports/17/dismiss') current = { ...current, state: 'resolved', resolution: 'dismissed', resolutionReason: 'duplicate' };
      if (path === 'api/v1/reports/17/remove-and-ban') {
        current = { ...current, state: 'resolved', resolution: 'removed_banned' };
        return json({ report: current });
      }
      if (path === 'api/v1/bans') return json({ id: 'b', target: { type: 'broadcastId', value: 'ABC234' }, state: 'active', reason: 'x', createdAt: '', createdBy: '', expiresAt: null }, 201);
      return json(current);
    }
    if (path === 'api/v1/reports/17') return json(current);
    return json({});
  };
  return handler;
}

afterEach(cleanup);

for (const width of [1280, 390]) {
  const phone = width <= 720;
  describe(`Reports at ${width} px`, () => {
    beforeEach(() => setWidth(width));

    it('lists incidents with their target, categories and counts', async () => {
      mount((path) => (path.startsWith('api/v1/reports?') ? json(page([incident(), incident({ id: 9, state: 'acknowledged', targetKind: 'stream', removable: false, roomCode: undefined, targetNickname: undefined, broadcastIds: ['XYZ789'], note: undefined, count: 1, reporters: 1, live: false })])) : json({})));
      const list = await screen.findByRole('list', { name: 'Report incidents' });
      const rows = within(list).getAllByRole('link');
      expect(rows[0].getAttribute('href')).toBe('#/reports/17');
      expect(rows[0].textContent).toContain('Alice');
      expect(rows[0].textContent).toContain('Harassment or hate · Spam or scam');
      expect(rows[0].textContent).toContain('3 reports from 2 reporters');
      expect(rows[1].textContent).toContain('stream XYZ789');
      expect(rows[1].textContent).toContain('no longer live');
      // No reporter in the list: the incident page is the one place.
      expect(list.textContent).not.toContain('Bob');
    });

    it('shows the no-pager banner only once reports have arrived', async () => {
      mount((path) => (path.startsWith('api/v1/reports?') ? json(page([incident()], { route: false, incidents: 1 })) : json({})));
      expect((await screen.findByRole('alert')).textContent).toContain('No pager for reports');
      cleanup();
      mount((path) => (path.startsWith('api/v1/reports?') ? json(page([], { route: false, incidents: 0 })) : json({})));
      await screen.findByText(/No open reports/);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('says reports are refused without a hash key', async () => {
      mount((path) => (path.startsWith('api/v1/reports?') ? json(page([], { hashKey: false, refused: 4 })) : json({})));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Reports are refused');
      expect(alert.textContent).toContain('4 refused so far');
    });

    it('shows every report with the reporter’s nickname and hash', async () => {
      mount(detailHandler(incident()), '17');
      const reports = await screen.findByRole('list', { name: 'Reports' });
      expect(reports.textContent).toContain('Bob');
      expect(reports.textContent).toContain('3a7f09c2d41e88b0');
      expect(reports.textContent).toContain('keeps shouting slurs');
    });

    it(`lays the decision out for ${phone ? 'a phone: one step’s buttons in the bottom bar' : 'a desktop'}`, async () => {
      mount(detailHandler(incident()), '17');
      const panel = await screen.findByRole('complementary', { name: 'Decision' });
      expect(panel.getAttribute('data-layout')).toBe(phone ? 'phone' : 'desktop');
      expect(within(panel).queryByRole('list', { name: 'Progress' }) === null).toBe(phone);
      // Open: the Look step's buttons, and nothing from the Decide step.
      expect(within(panel).getByRole('button', { name: 'Acknowledge only' })).toBeTruthy();
      expect(within(panel).getByRole('link', { name: /Watch & acknowledge/ })).toBeTruthy();
      expect(within(panel).queryByRole('button', { name: /Not a violation/ })).toBeNull();
      expect(within(panel).queryByRole('button', { name: /Violation/ })).toBeNull();
    });

    it('acknowledges, then dismisses with a reason', async () => {
      const session = mount(detailHandler(incident()), '17');
      fireEvent.click(await screen.findByRole('button', { name: 'Acknowledge only' }));
      const notViolation = await screen.findByRole('button', { name: /Not a violation/ });
      // Decide: the two choices only.
      expect(screen.queryByRole('button', { name: 'Acknowledge only' })).toBeNull();
      fireEvent.click(notViolation);
      fireEvent.click(screen.getByLabelText('Duplicate'));
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss report #17' }));
      await waitFor(() => expect(session.calls.some((c) => c.path === 'api/v1/reports/17/dismiss')).toBe(true));
      const call = session.calls.find((c) => c.path === 'api/v1/reports/17/dismiss')!;
      expect(bodyOf(call)).toEqual({ reason: 'duplicate' });
      expect(session.calls.map((c) => c.path)).toContain('api/v1/reports/17/acknowledge');
    });

    it('removes and bans a person, with the ban’s length and reason', async () => {
      const session = mount(detailHandler(incident({ state: 'acknowledged' })), '17');
      fireEvent.click(await screen.findByRole('button', { name: /^Violation/ }));
      fireEvent.click(screen.getByLabelText(/Remove and ban/));
      fireEvent.click(screen.getByLabelText('7 days'));
      fireEvent.click(screen.getByRole('button', { name: 'Remove and ban' }));
      await waitFor(() => expect(session.calls.some((c) => c.path === 'api/v1/reports/17/remove-and-ban')).toBe(true));
      const body = bodyOf(session.calls.find((c) => c.path === 'api/v1/reports/17/remove-and-ban')!) as {
        reason: string;
        expiresAt: string;
      };
      expect(body.reason).toContain('report #17');
      expect(Date.parse(body.expiresAt) - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
      expect(await screen.findByText(/Banned Alice's address and removed them/)).toBeTruthy();
    });

    it('ends and bans a broadcast through the shared kill-and-ban module', async () => {
      const session = mount(detailHandler(incident({ state: 'acknowledged', removable: false, targetKind: 'stream' })), '17');
      fireEvent.click(await screen.findByRole('button', { name: /^Violation/ }));
      fireEvent.click(screen.getByLabelText(/End and ban ABC234/));
      fireEvent.click(screen.getByRole('button', { name: 'End and ban ABC234' }));
      await waitFor(() => expect(session.calls.some((c) => c.path === 'api/v1/bans')).toBe(true));
      const ban = bodyOf(session.calls.find((c) => c.path === 'api/v1/bans')!) as { target: { type: string; value: string } };
      expect(ban.target).toEqual({ type: 'broadcastId', value: 'ABC234' });
      // No Remove for a stream.
      expect(screen.queryByLabelText(/Remove from room/)).toBeNull();
    });

    it('offers no gawk action on a Mumble user', async () => {
      mount(detailHandler(incident({ state: 'acknowledged', targetKind: 'voiceUser', voiceName: 'MumbleMike', removable: false, broadcasts: [], broadcastIds: [] })), '17');
      await screen.findByText(/MumbleMike \(Mumble\) is on the voice server/);
      expect(screen.queryByRole('button', { name: /^Violation/ })).toBeNull();
    });

    it('is read-only once resolved', async () => {
      mount(detailHandler(incident({ state: 'resolved', resolution: 'removed_banned', resolvedBy: 'op@example.org' })), '17');
      const panel = await screen.findByRole('complementary', { name: 'Decision' });
      expect(panel.textContent).toContain('removed and banned');
      expect(within(panel).queryAllByRole('button')).toHaveLength(0);
    });
  });
}
