// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { DipExplanation, DipReport, Mover } from '../api/types.ts';
import { DipTable } from './DipPanel.tsx';

// TH9/UD21 with R36's TU8: one row per dip episode, its three largest movers
// inline and who else dipped; opening a row shows everything that moved.

afterEach(cleanup);

const mover = (signal: string, from: number, to: number, unit?: string): Mover => ({
  signal,
  from,
  to,
  magnitude: Math.abs(to - from),
  unit,
  semantic: 'counter',
  provenance: 'relay',
});

function episode(over: Partial<DipExplanation> = {}): DipExplanation {
  return {
    fromMs: new Date(2026, 3, 4, 20, 23, 58).getTime(),
    toMs: 0,
    durationMs: 12_000,
    worstValue: 12.34,
    baseline: 59.6,
    movers: [mover('keyframesDropped', 0, 7), mover('ingressLoss', 0, 3, '%'), mover('rtt', 20, 140, 'ms'), mover('jitter', 1, 9, 'ms')],
    moversOmitted: 2,
    correlation: { peersReporting: 3, peersDipped: 2, confidence: 0.55, statement: 'Two other viewers dipped at the same time.' },
    ...over,
  };
}

function report(episodes: DipExplanation[], note?: string): DipReport {
  return { sessionId: 's', broadcastKey: 'b', role: 'viewer', primary: 'receivedFps', episodes, note };
}

const bodyRows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);

describe('DipTable', () => {
  it('says why there is nothing, in the server’s words when it has some', () => {
    render(<DipTable report={report([])} />);
    expect(screen.getByRole('region', { name: 'Dips' })).toBeTruthy();
    expect(screen.getByText('No dip episodes in this session.')).toBeTruthy();
    cleanup();
    render(<DipTable report={report([], 'no fps samples to look at')} />);
    expect(screen.getByText('no fps samples to look at')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('draws one row per episode with its depth, three largest movers and peers', () => {
    render(
      <DipTable
        report={report([
          episode(),
          episode({
            fromMs: 2,
            movers: undefined,
            moversOmitted: undefined,
            correlation: { peersReporting: 0, peersDipped: 0, confidence: 0, statement: 'Nobody else reported.' },
          }),
          episode({ fromMs: 3, correlation: { peersReporting: 4, peersDipped: 0, confidence: 0.5, statement: 's' } }),
          episode({ fromMs: 4, correlation: { peersReporting: 2, peersDipped: 2, confidence: 0.9, statement: 's' } }),
        ])}
      />,
    );
    expect(screen.getByText(/4 collapses of receivedFps below half this session’s own baseline \(60\)/)).toBeTruthy();
    const rows = bodyRows();
    expect(rows).toHaveLength(4);

    const [first, second, third, fourth] = rows;
    expect(within(first).getByText('12s')).toBeTruthy();
    expect(first.textContent).toContain('12.3 / 60');
    // Only the three largest movers inline, "0 → 7" style, and how many more there are.
    expect(within(first).getByText('keyframesDropped').parentElement!.textContent).toBe('keyframesDropped0 → 7');
    expect(within(first).getByText('ingressLoss').parentElement!.textContent).toBe('ingressLoss0 → 3 %');
    expect(within(first).getByText('rtt')).toBeTruthy();
    expect(within(first).queryByText('jitter')).toBeNull();
    expect(within(first).getByText('+3')).toBeTruthy();
    expect(within(first).getByText('2 of 3 dipped too').getAttribute('title')).toBe('Two other viewers dipped at the same time.');

    expect(within(second).getByText('nothing else moved')).toBeTruthy();
    expect(within(second).getByText('no other session reporting')).toBeTruthy();
    expect(within(third).getByText('alone — 4 others steady')).toBeTruthy();
    expect(within(fourth).getByText('all 2 dipped too')).toBeTruthy();
  });

  it('opens one episode at a time to show every mover with its provenance', () => {
    render(
      <DipTable
        report={report([
          episode(),
          episode({
            fromMs: 2,
            movers: [],
            moversOmitted: 0,
            correlation: { peersReporting: 1, peersDipped: 1, confidence: 0.3, statement: 'One other viewer dipped.' },
          }),
          episode({
            fromMs: 3,
            correlation: { peersReporting: 0, peersDipped: 0, confidence: 0, statement: 'Nobody else reported.' },
          }),
        ])}
      />,
    );
    const open = () => screen.getAllByRole('button', { name: 'Show everything that moved' });
    expect(open()).toHaveLength(3);

    fireEvent.click(open()[0]);
    const hide = screen.getByRole('button', { name: 'Hide what moved' });
    expect(hide.getAttribute('aria-expanded')).toBe('true');
    const detail = screen.getByRole('columnheader', { name: 'before → during' }).closest('table')!;
    const moverRows = within(detail).getAllByRole('row').slice(1);
    expect(moverRows.map((r) => r.firstElementChild!.textContent)).toEqual(['keyframesDropped', 'ingressLoss', 'rtt', 'jitter']);
    expect(within(moverRows[2]).getByText('20 → 140 ms')).toBeTruthy();
    expect(within(moverRows[2]).getByText('relay')).toBeTruthy();
    expect(screen.getByText('2 further signal(s) moved and are not shown; the list is ranked by magnitude.')).toBeTruthy();
    expect(
      screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'Two other viewers dipped at the same time. (55% confidence, from 3 reporting peers)'),
    ).toBeTruthy();

    // Opening another closes the first.
    fireEvent.click(open()[0]);
    expect(screen.getAllByRole('button', { name: 'Hide what moved' })).toHaveLength(1);
    expect(screen.queryByRole('columnheader', { name: 'before → during' })).toBeNull();
    expect(screen.getByText(/Nothing else moved materially inside this window/)).toBeTruthy();
    expect(screen.queryByText(/further signal/)).toBeNull();
    expect(
      screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'One other viewer dipped. (30% confidence, from 1 reporting peer)'),
    ).toBeTruthy();

    // With nobody else reporting there is no confidence to state.
    fireEvent.click(open()[1]);
    expect(screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'Nobody else reported.')).toBeTruthy();

    // And the open one closes on its own button.
    fireEvent.click(screen.getByRole('button', { name: 'Hide what moved' }));
    expect(screen.queryByRole('button', { name: 'Hide what moved' })).toBeNull();
  });

  it('counts a single collapse in the singular', () => {
    render(<DipTable report={report([episode({ movers: [mover('a', 0, 1)], moversOmitted: 0 })])} />);
    expect(screen.getByText(/^1 collapse of receivedFps/)).toBeTruthy();
    expect(within(bodyRows()[0]).queryByText(/^\+/)).toBeNull();
  });
});
