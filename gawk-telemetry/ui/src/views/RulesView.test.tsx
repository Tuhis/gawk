// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DiagnoseTrace, RuleDoc } from '../api/types.ts';
import { RulesView } from './RulesView.tsx';

// TH6/UD20: every rule, read-only, with — when a session is named — a trace of
// why each one did or did not fire on it.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = '';
});

const SID = '0123456789abcdef01234567';

// The trace summary is one sentence split around a link.
const summary = (re: RegExp) => (_: string, el: Element | null) => el?.tagName === 'P' && re.test(el.textContent ?? '');

const rules: RuleDoc[] = [
  {
    id: 'ingress-loss',
    scope: 'broadcast',
    verdict: 'the uplink is dropping packets',
    why: 'Loss before the relay hurts every viewer.',
    action: 'Check the broadcaster’s uplink.',
    requires: ['ingressLossRatio', 'codec'],
    provenance: ['relay'],
    thresholds: [{ name: 'lossRatio', value: 0.0125, unit: 'ratio', note: 'per scrape' }],
    clientOnly: false,
    maxConfidence: 1,
  },
  {
    id: 'decoder-stall',
    scope: 'viewer',
    media: 'camera',
    verdict: 'the decoder stalled',
    requires: [],
    provenance: ['client'],
    clientOnly: true,
    maxConfidence: 0.6,
  },
  { id: 'fps-dip', scope: 'viewer', verdict: 'fps dipped', requires: ['receivedFps'], provenance: ['client'], clientOnly: false, maxConfidence: 1 },
  { id: 'pod-drain', scope: 'relay', verdict: 'pod drained', requires: ['drain'], provenance: ['relay'], clientOnly: false, maxConfidence: 1 },
  { id: 'quiet', scope: 'viewer', verdict: 'nothing to say', requires: [], provenance: [], clientOnly: false, maxConfidence: 1 },
  { id: 'odd', scope: 'viewer', verdict: 'an outcome this page does not know', requires: [], provenance: [], clientOnly: false, maxConfidence: 1 },
];

const trace: DiagnoseTrace = {
  report: {
    subject: SID,
    scope: 'viewer',
    healthy: false,
    findings: [{ id: 'decoder-stall', verdict: 'the decoder stalled', severity: 'bad' }],
    passed: ['ingress-loss', 'quiet'],
    unavailable: [{ id: 'fps-dip', missingSignals: ['receivedFps'] }],
  },
  trace: [
    { id: 'ingress-loss', scope: 'broadcast', outcome: 'passed', read: { ingressLossRatio: 0.004 }, readText: { codec: 'h264' } },
    { id: 'decoder-stall', scope: 'viewer', outcome: 'fired', severity: 'bad' },
    { id: 'fps-dip', scope: 'viewer', outcome: 'unavailable', missing: ['receivedFps'] },
    { id: 'pod-drain', scope: 'relay', outcome: 'out-of-scope' },
    { id: 'quiet', scope: 'viewer', outcome: 'passed' },
    { id: 'odd', scope: 'viewer', outcome: 'mystery' },
  ],
};

function stub(opts: { rules?: RuleDoc[] | number; trace?: DiagnoseTrace | number } = {}) {
  const answer = (b: unknown) =>
    typeof b === 'number'
      ? new Response('', { status: b })
      : new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
  const f = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === 'v1/rules') return answer(opts.rules ?? rules);
    if (url.startsWith('v1/sessions/')) return answer(opts.trace ?? trace);
    return answer(404);
  });
  vi.stubGlobal('fetch', f);
  return f;
}

const card = (id: string) => document.getElementById(id) as HTMLElement;

describe('RulesView', () => {
  it('lists every rule shut, with its scope, media and client-only cap', async () => {
    const f = stub();
    render(<RulesView />);
    expect(await screen.findByText('6 rules · read-only')).toBeTruthy();
    expect(f.mock.calls.map((c) => String((c as unknown[])[0]))).toEqual(['v1/rules']);
    expect(document.title).toBe('rules — gawk telemetry');

    const stall = card('decoder-stall');
    expect(within(stall).getByText('camera')).toBeTruthy();
    expect(within(stall).getByText('client-only · max 60%')).toBeTruthy();
    expect(within(stall).getByText('the decoder stalled')).toBeTruthy();
    expect(within(card('ingress-loss')).queryByText(/client-only/)).toBeNull();
    // Shut: the body is not drawn.
    expect(screen.queryByText('Requires')).toBeNull();
    expect(screen.getAllByRole('button', { name: '▸' })).toHaveLength(6);
  });

  it('opens a rule to show its signals, thresholds and action, and carries that in the URL', async () => {
    stub();
    render(<RulesView />);
    await screen.findByText('6 rules · read-only');

    fireEvent.click(within(card('ingress-loss')).getByRole('button', { expanded: false }));
    const open = card('ingress-loss');
    expect(within(open).getByRole('button', { expanded: true }).textContent).toBe('▾');
    expect(window.location.hash).toContain('rule=ingress-loss');
    expect(within(open).getByText('Loss before the relay hurts every viewer.')).toBeTruthy();
    expect(within(open).getByText('ingressLossRatio')).toBeTruthy();
    const threshold = within(open).getByTitle('per scrape');
    expect(threshold.textContent).toBe('lossRatio = 0.013 ratio');
    expect(within(open).getByText('Check the broadcaster’s uplink.')).toBeTruthy();
    // No trace without a session.
    expect(within(open).queryByText('On this session')).toBeNull();

    // A rule with no requirements and no thresholds says so.
    fireEvent.click(within(card('decoder-stall')).getByRole('button'));
    const stall = card('decoder-stall');
    expect(within(stall).getByText('nothing')).toBeTruthy();
    expect(within(stall).getByText(/None — this rule fires on a signal being present/)).toBeTruthy();
    expect(within(stall).queryByText('Action')).toBeNull();
    // Only one is open at a time.
    expect(within(card('ingress-loss')).queryByText('Requires')).toBeNull();

    // Clicking the open one shuts it.
    fireEvent.click(within(stall).getByRole('button', { expanded: true }));
    expect(screen.queryByText('Requires')).toBeNull();
    expect(window.location.hash).not.toContain('rule=');
  });

  it('traces every rule against a session: what fired, what passed on which readings, and why the rest stayed silent', async () => {
    const f = stub();
    render(<RulesView />);
    await screen.findByText('6 rules · read-only');

    fireEvent.change(screen.getByPlaceholderText('session id'), { target: { value: SID } });
    fireEvent.click(screen.getByRole('button', { name: 'trace' }));
    expect(await screen.findByText(summary(/^Tracing 01234567 — 1 fired, 2 passed, 1 unavailable\.$/))).toBeTruthy();
    expect(f.mock.calls.map((c) => String((c as unknown[])[0]))).toContain(`v1/sessions/${SID}/diagnose?trace=1`);
    expect(screen.getByRole('link', { name: '01234567' }).getAttribute('href')).toBe(`#/session/${SID}`);

    // The chip on each card.
    expect(within(card('decoder-stall')).getByText(/fired/, { selector: 'span' })).toBeTruthy();
    expect(within(card('decoder-stall')).getByTitle('bad')).toBeTruthy();
    expect(within(card('fps-dip')).getByText('unavailable')).toBeTruthy();
    expect(within(card('pod-drain')).getByText('out-of-scope')).toBeTruthy();

    const explain = (id: string) => {
      fireEvent.click(within(card(id)).getByRole('button', { expanded: false }));
      const heading = within(card(id)).getByText('On this session');
      return heading.nextElementSibling?.textContent;
    };
    expect(explain('ingress-loss')).toBe(
      'It ran and did not fire. It read ingressLossRatio = 0.00, codec = h264, and none of that crossed its thresholds.',
    );
    // The readings are also shown beside the signals they came from.
    expect(within(card('ingress-loss')).getByText('= 0.00')).toBeTruthy();
    expect(within(card('ingress-loss')).getByText('= h264')).toBeTruthy();
    expect(explain('quiet')).toBe('It ran and did not fire.');
    expect(explain('decoder-stall')).toBe('It fired. The evidence is on the session page, with each signal’s provenance.');
    expect(explain('fps-dip')).toMatch(/^It could not run: receivedFps was not present\./);
    expect(within(card('fps-dip')).getByText('— absent')).toBeTruthy();
    expect(explain('pod-drain')).toBe('This rule only applies to relay subjects, and this session is not one.');
    expect(explain('odd')).toBe('—');
  });

  it('opens straight onto a traced session from the URL, and drops the trace for a non-session', async () => {
    window.location.hash = `#/rules?session=${SID}`;
    const f = stub();
    render(<RulesView />);
    expect(await screen.findByText(summary(/1 fired, 2 passed/))).toBeTruthy();
    expect((screen.getByPlaceholderText('session id') as HTMLInputElement).value).toBe(SID);

    fireEvent.change(screen.getByPlaceholderText('session id'), { target: { value: 'not-a-session' } });
    fireEvent.click(screen.getByRole('button', { name: 'trace' }));
    await waitFor(() => expect(screen.queryByText(summary(/fired, .* passed/))).toBeNull());
    expect(f.mock.calls.filter((c) => String((c as unknown[])[0]).startsWith('v1/sessions/'))).toHaveLength(1);
  });

  it('shows nothing traced when the trace read fails, and the error when the rule list does', async () => {
    window.location.hash = `#/rules?session=${SID}`;
    stub({ trace: 500 });
    render(<RulesView />);
    await screen.findByText('6 rules · read-only');
    expect(screen.queryByText(summary(/fired, .* passed/))).toBeNull();
    expect(screen.queryByText('unavailable')).toBeNull();
    cleanup();

    window.location.hash = '';
    stub({ rules: 502 });
    render(<RulesView />);
    expect(await screen.findByText('HTTP 502')).toBeTruthy();
    expect(screen.getByText('0 rules · read-only')).toBeTruthy();
  });
});
