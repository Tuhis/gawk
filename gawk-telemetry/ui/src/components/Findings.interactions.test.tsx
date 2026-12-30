// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Report } from '../api/types.ts';
import { findingToMarkdown, reportToMarkdown } from '../lib/export.ts';
import { FindingCard, ReportPanel } from './Findings.tsx';
import { SeverityDot } from './SeverityBadge.tsx';

// What Findings.test.tsx leaves out: the links from a finding into the rules
// and the explorer, the passed / unavailable lists, and the markdown copies.

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

afterEach(cleanup);

const report: Report = {
  subject: 'aaaa',
  scope: 'session',
  healthy: false,
  findings: [
    {
      id: 'decoder-choking',
      verdict: 'Decoder choking',
      severity: 'warn',
      confidence: 0.6,
      evidence: [
        { signal: 'viewer.decodeFps', value: 12, unit: 'fps', from: 'client', comparison: '< 50 % of sent' },
        { signal: 'subscriber.dropped', value: 3, from: 'relay' },
        { signal: 'decoder', text: 'software (libvpx)' },
      ],
    },
  ],
  passed: ['stall-attribution'],
  unavailable: [{ id: 'config-or-limits', missingSignals: ['relay.framesRelayedPerSec', 'relay.queueDepth'] }],
};

describe('FindingCard', () => {
  it('links the rule and a client signal into the explorer over the session’s range', () => {
    render(<FindingCard finding={report.findings![0]} sessionId="s1" fromMs={1000} toMs={2000} />);
    expect(screen.getByRole('link', { name: 'decoder-choking' }).getAttribute('href')).toBe('#/rules?rule=decoder-choking');
    // The field is the last dotted segment — what the explorer plots.
    expect(screen.getByRole('link', { name: 'viewer.decodeFps' }).getAttribute('href')).toBe(
      '#/explore?sessions=s1&fields=decodeFps&from=1000&to=2000',
    );
    // A relay counter is not a client field: nothing to plot.
    expect(screen.queryByRole('link', { name: 'subscriber.dropped' })).toBeNull();
    expect(screen.getByText('subscriber.dropped')).toBeTruthy();
  });

  it('prints a value with its unit, or the evidence’s own words, and calls unattributed evidence derived', () => {
    render(<FindingCard finding={report.findings![0]} />);
    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[0]).getByText('12 fps')).toBeTruthy();
    expect(within(rows[0]).getByText('< 50 % of sent')).toBeTruthy();
    expect(within(rows[2]).getByText('software (libvpx)')).toBeTruthy();
    expect(within(rows[2]).getByText('derived')).toBeTruthy();
    // No session: no explorer links at all.
    expect(screen.queryByRole('link', { name: 'viewer.decodeFps' })).toBeNull();
  });

  it('copies the finding as markdown and says so', async () => {
    render(<FindingCard finding={report.findings![0]} />);
    fireEvent.click(screen.getByRole('button', { name: 'copy md' }));
    expect(await screen.findByRole('button', { name: 'copied' })).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(findingToMarkdown(report.findings![0]));
  });

  it('does not claim a copy the clipboard refused', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    render(<FindingCard finding={report.findings![0]} />);
    fireEvent.click(screen.getByRole('button', { name: 'copy md' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'copy md' })).toBeTruthy();
  });
});

describe('ReportPanel', () => {
  it('expands to list what passed and what was missing, each linked to its rule', () => {
    render(<ReportPanel report={report} heading="Diagnosis" />);
    expect(screen.getByRole('heading', { name: 'Diagnosis' })).toBeTruthy();
    expect(screen.getByText('1 finding')).toBeTruthy();
    const toggle = screen.getByRole('button', { name: /1 passed · 1 unavailable/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Passed')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('link', { name: 'stall-attribution' }).getAttribute('href')).toBe('#/rules?rule=stall-attribution');
    expect(screen.getByRole('link', { name: 'config-or-limits' }).getAttribute('href')).toBe('#/rules?rule=config-or-limits');
    expect(screen.getByText(/missing relay\.framesRelayedPerSec, relay\.queueDepth/)).toBeTruthy();

    fireEvent.click(toggle);
    expect(screen.queryByText('Passed')).toBeNull();
  });

  it('says “None” for empty lists rather than leaving a blank', () => {
    render(<ReportPanel report={{ subject: 'x', scope: 'session', healthy: true, passed: ['one'] }} />);
    expect(screen.getByText('No rule fired. 1 check passed.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /1 passed · 0 unavailable/ }));
    expect(screen.getByText('None — every rule in scope had what it needed.')).toBeTruthy();
    cleanup();
    render(<ReportPanel report={{ subject: 'x', scope: 'session', healthy: true }} />);
    fireEvent.click(screen.getByRole('button', { name: /0 passed · 0 unavailable/ }));
    expect(screen.getByText('None.')).toBeTruthy();
  });

  it('copies the whole report as markdown under its title', async () => {
    render(<ReportPanel report={report} title="Session s1" />);
    fireEvent.click(screen.getByRole('button', { name: 'copy report md' }));
    expect(await screen.findByRole('button', { name: 'copied' })).toBeTruthy();
    // The export carries its own timestamp, so compare everything but that line.
    const sent = writeText.mock.calls[0][0];
    expect(sent.startsWith('## Session s1\n')).toBe(true);
    const strip = (md: string) => md.replace(/^_Exported .*_$/m, '');
    expect(strip(sent)).toBe(strip(reportToMarkdown(report, { title: 'Session s1' })));
  });
});

describe('SeverityDot', () => {
  it('keeps the severity word in the accessibility tree and the title', () => {
    render(<SeverityDot severity="bad" />);
    const word = screen.getByText('bad');
    expect((word.parentElement as HTMLElement).getAttribute('title')).toBe('bad');
  });
});
