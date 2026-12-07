import { useCallback, useEffect, useState } from 'react';

import { fetchHistoryCalls } from '../api/client.ts';
import type { CallRow, CallsPage } from '../api/types.ts';
import { CoverageNote, DataSince } from '../components/Chrome.tsx';
import { SeverityBadge } from '../components/SeverityBadge.tsx';
import { compactTime, dur, EMPTY } from '../lib/format.ts';
import { useNarrow } from '../lib/useNarrow.ts';
import { href, useDocumentTitle, useUrlState } from '../router/router.ts';
import t from '../components/tables.module.css';
import styles from './CallsView.module.css';
import view from './view.module.css';

// R93 (docs/97 D12, board 5): the list of calls. A call is a room whose
// sessions include a call session, a camera or a face; the server builds the
// rows (`/v1/history/calls`) and this page only lays them out. Each row links
// to the room page, which groups a call by participant.

const RANGES = [
  { label: '24h', ms: 24 * 3600_000 },
  { label: '7d', ms: 7 * 24 * 3600_000 },
  { label: '14d', ms: 14 * 24 * 3600_000 },
];

function length(c: CallRow): string {
  const end = c.live ? Date.now() : c.endedAtMs;
  return end && c.startedAtMs ? dur(end - c.startedAtMs) : EMPTY;
}

function reporting(c: CallRow): string {
  return `${c.participants} participant${c.participants === 1 ? '' : 's'}`;
}

function concealed(c: CallRow): string {
  return c.voiceConcealedPct === undefined ? 'no voice' : `${c.voiceConcealedPct.toFixed(1)} %`;
}

function findings(c: CallRow): string {
  return c.findings.length ? c.findings.join(', ') : EMPTY;
}

function Health({ c }: { c: CallRow }) {
  return (
    <span className={styles.health}>
      <SeverityBadge severity={c.severity} />
      {c.live && (
        <span className={styles.live} title="Still running">
          <i aria-hidden />
          live
        </span>
      )}
    </span>
  );
}

export function CallsView() {
  useDocumentTitle('calls — gawk telemetry');
  const [range, setRange] = useUrlState('range', '7d');
  const rangeMs = RANGES.find((r) => r.label === range)?.ms ?? 7 * 24 * 3600_000;
  const narrow = useNarrow();

  const [page, setPage] = useState<CallsPage | null>(null);
  const [rows, setRows] = useState<CallRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [fromMs, setFromMs] = useState(0);

  useEffect(() => {
    const ac = new AbortController();
    const from = Date.now() - rangeMs;
    setFromMs(from);
    setLoading(true);
    fetchHistoryCalls({ fromMs: from, limit: 200 }, ac.signal)
      .then((p) => {
        setPage(p);
        setRows(p.rows);
        setError(null);
      })
      .catch((e: unknown) => {
        if (ac.signal.aborted) return;
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => setLoading(false));
    return () => ac.abort();
  }, [rangeMs]);

  const loadMore = useCallback(() => {
    const cursor = page?.nextCursor;
    if (!cursor || loading) return;
    setLoading(true);
    fetchHistoryCalls({ fromMs, limit: 200, cursor })
      .then((p) => {
        setPage(p);
        setRows((prev) => [...prev, ...p.rows]);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [page?.nextCursor, fromMs, loading]);

  const rangeWords = range === '24h' ? 'last 24 hours' : range === '14d' ? 'last 14 days' : 'last 7 days';

  return (
    <div className={view.page}>
      <div className={view.crumbs}>
        <a href={href('history')}>History</a>
        <span>/</span>
        <span>calls</span>
      </div>
      <header className={view.head}>
        <h1 className={view.title}>Calls</h1>
        <span className={view.subtitle}>
          rooms with cameras · {rangeWords}
          {page ? ` · ${page.total} call${page.total === 1 ? '' : 's'}` : ''}
        </span>
        <span className={view.spacer} />
        <DataSince coverage={page?.coverage} fromMs={fromMs} />
        <div className={view.seg} role="group" aria-label="Range">
          {RANGES.map((r) => (
            <button key={r.label} type="button" aria-pressed={range === r.label} onClick={() => setRange(r.label)}>
              {r.label}
            </button>
          ))}
        </div>
      </header>

      <CoverageNote coverage={page?.coverage} />
      {error && <p className={view.error}>{error}</p>}

      <section className={`${view.panel} ${view.panelClip}`}>
        {rows.length === 0 && !loading ? (
          <p className={`${view.note} ${view.panelB}`}>
            No calls in this range.{' '}
            {page?.coverage.reason === 'none'
              ? 'This service has nothing stored at all yet — the range is unanswerable, not empty.'
              : page?.coverage.reason === 'before-data'
                ? 'Nothing is missing: the service has only been collecting since the date beside the range.'
                : 'The range is fully covered — this really is nothing rather than nothing kept.'}
          </p>
        ) : narrow ? (
          <div className={styles.list} role="list" aria-label="calls">
            {rows.map((c) => (
              <a key={c.roomKey} role="listitem" className={styles.item} href={href('room', c.roomKey)}>
                <Health c={c} />
                <span className={styles.body}>
                  <span className={styles.key}>{c.roomKey}</span>
                  <span className={styles.facts}>
                    {compactTime(c.startedAtMs)} · {length(c)} · {reporting(c)} · {c.cameras} camera
                    {c.cameras === 1 ? '' : 's'} · voice {concealed(c)}
                  </span>
                  {c.findings.length > 0 && <span className={styles.facts}>{findings(c)}</span>}
                </span>
              </a>
            ))}
          </div>
        ) : (
          <div className={t.wrap}>
            <table className={`${t.tbl} ${styles.tbl}`} aria-label="calls">
              <thead>
                <tr>
                  <th>Health</th>
                  <th>Call</th>
                  <th>Started</th>
                  <th className={t.r}>Length</th>
                  <th>Reporting</th>
                  <th className={t.r}>Cameras</th>
                  <th className={t.r}>Voice concealed (worst)</th>
                  <th>Findings</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.roomKey}>
                    <td>
                      <Health c={c} />
                    </td>
                    <td className={t.mono}>
                      <a href={href('room', c.roomKey)}>{c.roomKey}</a>
                    </td>
                    <td>{compactTime(c.startedAtMs)}</td>
                    <td className={t.r}>{length(c)}</td>
                    <td>{reporting(c)}</td>
                    <td className={t.r}>{c.cameras}</td>
                    <td className={`${t.r} ${c.voiceConcealedPct === undefined ? t.dim : ''}`}>{concealed(c)}</td>
                    <td className={`${t.mono} ${c.findings.length ? '' : t.dim}`} title={findings(c)}>
                      {findings(c)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className={t.foot}>
          <span>
            {loading
              ? 'Loading…'
              : page
                ? rows.length < page.total
                  ? `${rows.length} of ${page.total}`
                  : `${rows.length} of ${page.total} · the whole range is shown`
                : ''}
          </span>
          {page?.nextCursor && !loading && (
            <button type="button" className={`${view.button} ${view.buttonSmall}`} onClick={loadMore}>
              Load more
            </button>
          )}
        </div>
      </section>

      <p className={view.note}>
        A call is a room whose sessions include a call session, a camera or a face. “Reporting” counts
        people who sent diagnostics, never the room’s size.
      </p>
    </div>
  );
}
