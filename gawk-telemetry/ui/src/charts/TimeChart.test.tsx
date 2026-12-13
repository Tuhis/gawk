// @vitest-environment jsdom
import { cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EChartsOption, EChartsType } from './echarts.ts';
import { tooltipTime } from '../lib/format.ts';

// The single-chart component and the hook every chart mounts through, against
// an ECharts stand-in that records what it is told: jsdom has no canvas, and
// what this code owns is the option it builds and the instance's lifecycle.

class FakeChart {
  options: Array<{ option: EChartsOption; opts: unknown }> = [];
  resizes = 0;
  disposed = false;
  group = '';
  readonly el: HTMLElement;
  constructor(el: HTMLElement) {
    this.el = el;
  }
  setOption(option: EChartsOption, opts?: unknown) {
    this.options.push({ option, opts });
  }
  resize() {
    this.resizes++;
  }
  dispose() {
    this.disposed = true;
  }
}

const fake = { charts: [] as FakeChart[], connected: [] as string[] };

vi.mock('./echarts.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./echarts.ts')>()),
  echarts: {
    init: (el: HTMLElement) => {
      const c = new FakeChart(el);
      fake.charts.push(c);
      return c;
    },
    connect: (group: string) => fake.connected.push(group),
  },
}));

class FakeResizeObserver {
  static all: FakeResizeObserver[] = [];
  observed: Element[] = [];
  disconnected = false;
  readonly cb: () => void;
  constructor(cb: () => void) {
    this.cb = cb;
    FakeResizeObserver.all.push(this);
  }
  observe(el: Element) {
    this.observed.push(el);
  }
  unobserve() {}
  disconnect() {
    this.disconnected = true;
  }
}

const { useChart } = await import('./useChart.ts');
const { TimeChart } = await import('./TimeChart.tsx');
type Series = import('./TimeChart.tsx').Series;

beforeEach(() => {
  fake.charts = [];
  fake.connected = [];
  FakeResizeObserver.all = [];
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Loose views of the option: the shapes ECharts accepts are wide unions.
type Obj = Record<string, unknown>;
type SeriesOpt = Obj & { name: string; data: unknown; markArea?: Obj & { data: Array<[Obj, Obj]> }; markLine?: Obj & { data: Obj[] } };
const lastOption = (i = 0) => fake.charts[i].options.at(-1)!.option as Obj;
const seriesOf = (o: Obj) => o.series as SeriesOpt[];

function Probe({ option, group, onInit, notMerge }: { option: EChartsOption | null; group?: string; onInit?: (c: EChartsType) => void; notMerge?: boolean }) {
  const ref = useChart(option, { group, onInit, notMerge });
  return <div ref={ref} data-testid="plot" />;
}

describe('useChart', () => {
  it('mounts one instance on the element and sets the option without merging', () => {
    const onInit = vi.fn();
    const option = { series: [] };
    render(<Probe option={option} onInit={onInit} />);
    expect(fake.charts).toHaveLength(1);
    expect(fake.charts[0].el).toBe(screen.getByTestId('plot'));
    expect(onInit).toHaveBeenCalledWith(fake.charts[0]);
    expect(fake.charts[0].options).toEqual([{ option, opts: { notMerge: true } }]);
  });

  it('re-sets a changed option on the same instance, never re-creating it', () => {
    const { rerender } = render(<Probe option={{ a: 1 }} onInit={() => {}} />);
    rerender(<Probe option={{ a: 2 }} onInit={() => {}} notMerge={false} />);
    expect(fake.charts).toHaveLength(1);
    expect(fake.charts[0].options.map((o) => o.option)).toEqual([{ a: 1 }, { a: 2 }]);
    expect(fake.charts[0].options[1].opts).toEqual({ notMerge: false });
  });

  it('sets nothing while the option is null', () => {
    render(<Probe option={null} />);
    expect(fake.charts[0].options).toEqual([]);
  });

  it('follows its container’s size', () => {
    render(<Probe option={null} />);
    const ro = FakeResizeObserver.all[0];
    expect(ro.observed).toEqual([screen.getByTestId('plot')]);
    ro.cb();
    ro.cb();
    expect(fake.charts[0].resizes).toBe(2);
  });

  it('joins its connect group, and on unmount leaves it, stops observing and disposes', () => {
    const { unmount } = render(<Probe option={null} group="lanes" />);
    const chart = fake.charts[0];
    expect(chart.group).toBe('lanes');
    expect(fake.connected).toEqual(['lanes']);
    unmount();
    expect(chart.group).toBe('');
    expect(chart.disposed).toBe(true);
    expect(FakeResizeObserver.all[0].disconnected).toBe(true);
  });

  it('does nothing without an element to mount on', () => {
    const { result } = renderHook(() => useChart({ a: 1 }));
    expect(result.current.current).toBeNull();
    expect(fake.charts).toHaveLength(0);
  });
});

const T0 = Date.UTC(2026, 10, 4, 20, 0, 0);
const fps: Series = { key: 'fps', label: 'decode fps', unit: 'fps', data: [[T0, 60], [T0 + 1000, null], [T0 + 2000, 58]] };
const rtt: Series = { key: 'rtt', label: 'rtt', data: [[T0, 40]], axis: 1, step: true, dashed: true, color: '#123456' };

describe('TimeChart', () => {
  it('draws nothing and says so when there are no series, keeping its height', () => {
    const { rerender } = render(<TimeChart series={[]} height={200} />);
    expect(screen.getByText('No data in this range.')).toBeTruthy();
    expect(fake.charts[0].options).toEqual([]);
    expect((screen.getByRole('img').parentElement as HTMLElement).style.height).toBe('200px');
    rerender(<TimeChart series={[]} empty="Nothing recorded for this field." />);
    expect(screen.getByText('Nothing recorded for this field.')).toBeTruthy();
  });

  it('keeps a gap as a break and puts the time axis on the requested extent', () => {
    render(<TimeChart series={[fps]} fromMs={T0} toMs={T0 + 60_000} unit="fps" ariaLabel="decode fps" />);
    expect(screen.getByRole('img', { name: 'decode fps' })).toBeTruthy();
    const o = lastOption();
    const [s] = seriesOf(o);
    expect(s.name).toBe('decode fps');
    expect(s.connectNulls).toBe(false);
    expect(s.data).toEqual([[T0, 60], [T0 + 1000, null], [T0 + 2000, 58]]);
    expect(o.xAxis).toMatchObject({ type: 'time', min: T0, max: T0 + 60_000 });
    const y = o.yAxis as Obj[];
    expect(y).toHaveLength(1);
    expect(y[0]).toMatchObject({ name: 'fps', min: 0 });
    // A single series needs no legend.
    expect(screen.queryByText('decode fps', { selector: 'span' })).toBeNull();
  });

  it('puts a series on the right axis when asked, with its own unit, and styles step and dashed lines', () => {
    render(<TimeChart series={[fps, rtt]} unitRight="ms" />);
    const o = lastOption();
    const y = o.yAxis as Obj[];
    expect(y).toHaveLength(2);
    expect(y[1]).toMatchObject({ name: 'ms' });
    const [, r] = seriesOf(o);
    expect(r).toMatchObject({ yAxisIndex: 1, step: 'end', lineStyle: { type: 'dashed', color: '#123456' } });
    expect((o.grid as Obj).right).toBe(52);
  });

  it('shows an HTML legend for two or more series, or when asked', () => {
    const { rerender } = render(<TimeChart series={[fps, rtt]} />);
    expect(screen.getByText('decode fps')).toBeTruthy();
    expect(screen.getByText('rtt')).toBeTruthy();
    rerender(<TimeChart series={[fps, rtt]} legend={false} />);
    expect(screen.queryByText('rtt')).toBeNull();
    rerender(<TimeChart series={[fps]} legend />);
    expect(screen.getByText('decode fps')).toBeTruthy();
  });

  it('hangs bands and markers on the first series only', () => {
    render(
      <TimeChart
        series={[fps, rtt]}
        bands={[
          { fromMs: T0, toMs: T0 + 1000, label: 'tab hidden', kind: 'veil' },
          { fromMs: T0 + 2000, toMs: T0 + 3000, label: 'dip', kind: 'dip' },
        ]}
        markers={[
          { atMs: T0 + 500, label: 're-home', kind: 'event' },
          { atMs: T0 + 900, label: 'switched to WiFi', kind: 'note' },
        ]}
      />,
    );
    const [first, second] = seriesOf(lastOption());
    expect(second.markArea).toBeUndefined();
    expect(second.markLine).toBeUndefined();
    expect(first.markArea!.data.map(([a, b]) => [a.xAxis, a.name, b.xAxis])).toEqual([
      [T0, 'tab hidden', T0 + 1000],
      [T0 + 2000, 'dip', T0 + 3000],
    ]);
    expect(first.markLine!.data.map((m) => [m.xAxis, m.name])).toEqual([
      [T0 + 500, 're-home'],
      [T0 + 900, 'switched to WiFi'],
    ]);
    // A note is drawn in the accent, a stored event in the quiet text colour.
    const colours = first.markLine!.data.map((m) => (m.lineStyle as Obj).color);
    expect(colours[0]).not.toBe(colours[1]);
  });

  it('draws thin buckets as an extra hollow series, only when there is one to draw', () => {
    const thin: Series = { ...fps, hollow: [[T0, 3], [T0 + 1000, null]] };
    const allNull: Series = { ...rtt, hollow: [[T0, null]] };
    render(<TimeChart series={[thin, allNull]} />);
    const names = seriesOf(lastOption()).map((s) => s.name);
    expect(names).toEqual(['decode fps', 'rtt', 'decode fps (thin)']);
    const hollow = seriesOf(lastOption())[2];
    expect(hollow).toMatchObject({ data: [[T0, 3], [T0 + 1000, null]], showSymbol: true, connectNulls: false });
  });

  it('adds the zoom slider under the axis only when asked, both zooms sharing one id', () => {
    const { rerender } = render(<TimeChart series={[fps]} />);
    expect(lastOption().dataZoom).toEqual([{ id: 'zoom', type: 'inside', filterMode: 'none' }]);
    rerender(<TimeChart series={[fps]} showZoom />);
    const zoom = lastOption().dataZoom as Obj[];
    expect(zoom.map((z) => z.type)).toEqual(['inside', 'slider']);
    expect((lastOption().grid as Obj).bottom).toBe(44);
  });

  it('writes the tooltip with the absolute time, an em dash for an absent reading, and escaped names', () => {
    render(<TimeChart series={[fps]} />);
    const tooltip = lastOption().tooltip as { formatter: (p: unknown) => string; position: (...a: unknown[]) => number[] };
    const html = tooltip.formatter([
      { marker: '•', seriesName: '<b>x</b>', value: [T0, 12.345] },
      { marker: '•', seriesName: 'gone', value: [T0, null] },
      { marker: '•', seriesName: 'big', value: [T0, 12_345.6] },
      { marker: '•', seriesName: 'small', value: [T0, 0.5] },
    ]);
    expect(html.startsWith(`${tooltipTime(T0)}<br/>`)).toBe(true);
    expect(html).toContain('&#60;b&#62;x&#60;/b&#62; <b>12.3</b>');
    expect(html).toContain('gone <b>—</b>');
    expect(html).toContain('big <b>12346</b>');
    expect(html).toContain('small <b>0.50</b>');
    // A single (non-array) param is handled the same way.
    expect(tooltip.formatter({ seriesName: 'one', value: [T0, Infinity] })).toContain('one <b>—</b>');
    // Pinned to the plot's top-right corner, whatever the cursor does.
    expect(tooltip.position(null, null, null, null, { contentSize: [100, 40], viewSize: [600, 160] })).toEqual([480, 10]);
  });

  it('draws an overlay over a chart with data, and a note beneath it', () => {
    const { rerender } = render(<TimeChart series={[fps]} overlay={<span>all buckets thin</span>} note="worst of 4 viewers" />);
    expect(screen.getByText('all buckets thin')).toBeTruthy();
    expect(screen.getByText('worst of 4 viewers').tagName).toBe('FIGCAPTION');
    rerender(<TimeChart series={[]} overlay={<span>all buckets thin</span>} />);
    expect(screen.queryByText('all buckets thin')).toBeNull();
  });
});
