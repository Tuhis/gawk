import { useCallback, useState } from 'react';

import { AuthRedirect } from '@gawk/oidc-session';
import { useApi } from '../auth/AuthContext.tsx';
import { ApiError } from '../api/client.ts';
import type { ReportDismissReason, ReportIncident, ReportsPage, ReportsStatus } from '../api/types.ts';
import { expiryFromNow, formatDuration, formatInstant } from '../lib/format.ts';
import { killAndBan } from '../lib/moderate.ts';
import { useNarrow } from '../lib/narrow.ts';
import { REPORT_DISMISS_REASONS, categoryLabel, describeReportResolution, reportTarget } from '../lib/reports.ts';
import { BAN_CHOICES } from '../lib/timeline.ts';
import { useLoader } from '../lib/useLoader.ts';
import { href, reportHref } from '../router/router.ts';
import ui from '../styles/ui.module.css';
import panel from './BroadcastTimelineView.module.css';
import styles from './ReportsView.module.css';

const REFRESH_MS = 10_000;

/**
 * Viewers' reports (R100, docs/103 §5.5): `#/reports` lists the incidents,
 * open ones pinned first; `#/reports/<id>` — where a page's `portalUrl`
 * lands — is one incident with every report and the actions.
 *
 * Nothing here acts on its own (D16): report counts are trivially gamed
 * without accounts, so every action is a person's.
 */
export function ReportsView({
  detail,
  killCooldownSeconds,
  refreshMs = REFRESH_MS,
}: {
  detail: string;
  killCooldownSeconds: number;
  refreshMs?: number;
}) {
  const id = Number(detail);
  if (detail && Number.isInteger(id) && id > 0) {
    return <ReportIncidentView id={id} killCooldownSeconds={killCooldownSeconds} refreshMs={refreshMs} />;
  }
  return <ReportsList refreshMs={refreshMs} />;
}

/**
 * The reports plane's two alarms (docs/103 §6, D10). Both say reports are
 * arriving and nobody is being told, which an operator must never have to
 * infer from silence. Renders nothing when the plane is healthy.
 */
export function ReportBanners({ status }: { status: ReportsStatus | null }) {
  if (!status) return null;
  return (
    <>
      {!status.route && status.incidents > 0 ? (
        <p className={ui.alarm} role="alert">
          <strong>No pager for reports.</strong> Viewers&apos; reports are arriving, but no enabled
          webhook delivers <code className={ui.mono}>report.received</code>, so nobody is told. Enable
          or add one in <a href={href('webhooks')}>Webhooks</a>.
        </p>
      ) : null}
      {!status.hashKey ? (
        <p className={ui.alarm} role="alert">
          <strong>Reports are refused.</strong> This deployment has no{' '}
          <code className={ui.mono}>-report-hash-key</code>, so a reporter cannot be recorded without
          keeping their address, which is not allowed
          {status.refused > 0 ? ` — ${status.refused} refused so far` : ''}. Set{' '}
          <code className={ui.mono}>reports.hashKey</code> in the chart; reports stay on the relays for
          24 hours and are picked up then.
        </p>
      ) : null}
    </>
  );
}

type Filter = 'unresolved' | 'resolved' | 'all';

function ReportsList({ refreshMs }: { refreshMs: number }) {
  const api = useApi();
  const [filter, setFilter] = useState<Filter>('unresolved');
  const load = useCallback(() => api.reports(filter), [api, filter]);
  const { data, error, loading, reload } = useLoader<ReportsPage>(load, refreshMs);
  const rows = data?.reports ?? [];

  return (
    <section>
      <div className={ui.head}>
        <h1>Reports</h1>
        <span className={ui.sub}>Viewers&apos; reports, folded by who or what they are about</span>
        <span className={ui.spacer} />
        <div className={ui.segmented} role="radiogroup" aria-label="Which reports">
          {(['unresolved', 'resolved', 'all'] as const).map((f) => (
            <label key={f} className={ui.segment}>
              <input type="radio" name="report-filter" checked={filter === f} onChange={() => setFilter(f)} />
              {f === 'unresolved' ? 'Unresolved' : f === 'resolved' ? 'Resolved' : 'All'}
            </label>
          ))}
        </div>
        <button type="button" onClick={reload}>
          Refresh
        </button>
      </div>
      <ReportBanners status={data?.status ?? null} />
      {error ? <p className={ui.error}>{error}</p> : null}

      {rows.length > 0 ? (
        <ul className={styles.list} aria-label="Report incidents">
          {rows.map((r) => (
            <li key={r.id} className={r.state === 'open' ? styles.rowOpen : styles.row}>
              <a className={styles.rowLink} href={reportHref(r.id)}>
                <span className={styles.rowHead}>
                  <StateBadge report={r} />
                  <strong className={styles.target}>{reportTarget(r)}</strong>
                  {r.roomCode ? <span className={ui.dim}>in room {r.room?.displayCode ?? r.roomCode}</span> : null}
                  {!r.live && r.state !== 'resolved' ? <span className={ui.badge}>no longer live</span> : null}
                </span>
                <span className={styles.rowFacts}>
                  {r.categories.map(categoryLabel).join(' · ')} — {r.count} {r.count === 1 ? 'report' : 'reports'} from{' '}
                  {r.reporters} {r.reporters === 1 ? 'reporter' : 'reporters'} · first {formatInstant(r.firstReportAt)}
                </span>
                {r.note ? <span className={styles.note}>&ldquo;{r.note}&rdquo;</span> : null}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {!loading && rows.length === 0 && !error ? (
        <p className={ui.dim}>
          {filter === 'unresolved'
            ? 'No open reports. Relays take reports only with -reports on; the incidents land here.'
            : 'No reports.'}
        </p>
      ) : null}
    </section>
  );
}

function ReportIncidentView({ id, killCooldownSeconds, refreshMs }: { id: number; killCooldownSeconds: number; refreshMs: number }) {
  const api = useApi();
  const load = useCallback(() => api.report(id), [api, id]);
  const { data, error, loadedAt, reload } = useLoader<ReportIncident>(load, refreshMs);
  const [note, setNote] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  if (!data) {
    return (
      <section>
        <p className={panel.breadcrumb}>
          <a href={href('reports')}>Reports</a> / #{id}
        </p>
        {error ? <p className={ui.error}>{error}</p> : <p className={ui.dim}>Loading…</p>}
      </section>
    );
  }
  const r = data;
  return (
    <section className={`${panel.view} ${styles.view}`}>
      <p className={panel.breadcrumb}>
        <a href={href('reports')}>Reports</a> / #{r.id}
      </p>
      <div className={panel.header}>
        <div className={panel.identity}>
          <div className={panel.titleRow}>
            <h1>Report about {reportTarget(r)}</h1>
            <StateBadge report={r} />
            {r.state !== 'resolved' ? (
              r.live ? <span className={ui.badgeBad}>live</span> : <span className={ui.badge}>no longer live</span>
            ) : null}
          </div>
          <span className={ui.sub}>
            {r.categories.map(categoryLabel).join(' · ')} — {r.count} {r.count === 1 ? 'report' : 'reports'} from{' '}
            {r.reporters} {r.reporters === 1 ? 'reporter' : 'reporters'}
          </span>
        </div>
      </div>
      {note ? <p className={ui.ok}>{note}</p> : null}
      {warning ? <p className={ui.warning}>{warning}</p> : null}
      {error ? <p className={ui.error}>{error}</p> : null}

      <div className={styles.layout}>
        <div className={styles.main}>
          <dl className={panel.facts}>
            <dt>Target</dt>
            <dd>
              {r.targetKind === 'person' ? 'A person in a room' : r.targetKind === 'voiceUser' ? 'A Mumble user in a room’s voice' : 'A stream'}
              {r.targetNickname ? ` — ${r.targetNickname}` : ''}
            </dd>
            {r.roomCode ? (
              <>
                <dt>Room</dt>
                <dd>
                  <code className={ui.mono}>{r.room?.displayCode ?? r.roomCode}</code>
                  {r.room ? (r.room.live ? (r.room.present ? ' · they are in it now' : ' · they are not in it now') : ' · not live') : ''}
                </dd>
              </>
            ) : null}
            {r.broadcasts.length > 0 ? (
              <>
                <dt>Broadcasts</dt>
                <dd>
                  {r.broadcasts.map((b) => (
                    <span key={b.id} className={styles.broadcast}>
                      <code className={ui.mono}>{b.id}</code>
                      {b.kind === 'camera' ? ' camera' : ''}
                      {b.live ? <span className={ui.badgeOk}>live</span> : <span className={ui.badge}>ended</span>}
                    </span>
                  ))}
                </dd>
              </>
            ) : null}
            <dt>First report</dt>
            <dd>
              {formatInstant(r.firstReportAt)} ({formatDuration(loadedAt - Date.parse(r.firstReportAt))} ago)
              {r.reminders > 0 ? ` · re-paged ${r.reminders}×` : ''}
            </dd>
          </dl>
          <h2 className={styles.subhead}>Reports</h2>
          <ol className={styles.reports} aria-label="Reports">
            {(r.reports ?? []).map((e) => (
              <li key={e.id} className={styles.report}>
                <div className={ui.row}>
                  <span className={ui.badgeWarn}>{categoryLabel(e.category)}</span>
                  <span className={ui.dim}>{formatInstant(e.receivedAt)}</span>
                  <span className={ui.spacer} />
                  <span className={styles.reporter} title="The reporter's room nickname and the keyed hash of their address. Shown only here.">
                    {e.reporterNickname || 'a viewer'}
                    {e.reporterHash ? <code className={ui.mono}> {e.reporterHash}</code> : null}
                  </span>
                </div>
                {e.note ? <p className={styles.note}>&ldquo;{e.note}&rdquo;</p> : <p className={ui.dim}>No note.</p>}
              </li>
            ))}
          </ol>
        </div>
        <ReportPanel
          key={`${r.id}-${r.state}`}
          report={r}
          killCooldownSeconds={killCooldownSeconds}
          onChanged={(n, w) => {
            setNote(n);
            setWarning(w);
            reload();
          }}
        />
      </div>
    </section>
  );
}

type Step = 'decide' | 'fine' | 'violation';

type Action = { kind: 'kill' | 'ban'; id: string } | { kind: 'remove' } | { kind: 'removeBan' };

function actionKey(a: Action): string {
  return a.kind === 'kill' || a.kind === 'ban' ? `${a.kind}:${a.id}` : a.kind;
}

/**
 * The incident's decision, the R70 pattern (docs/72): Look (Watch &
 * acknowledge, or Acknowledge only), then Decide (Not a violation, or
 * Violation with the action). Under 720 px it is a bar at the bottom of the
 * screen showing one step's buttons at a time.
 */
export function ReportPanel({
  report: r,
  killCooldownSeconds,
  onChanged,
}: {
  report: ReportIncident;
  killCooldownSeconds: number;
  onChanged: (note: string | null, warning: string | null) => void;
}) {
  const api = useApi();
  const narrow = useNarrow();
  const [step, setStep] = useState<Step>('decide');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState<ReportDismissReason>('not_a_violation');
  const actions: Action[] = [
    ...(r.removable ? [{ kind: 'remove' } as const, { kind: 'removeBan' } as const] : []),
    ...r.broadcasts.flatMap((b) => [{ kind: 'kill' as const, id: b.id }, { kind: 'ban' as const, id: b.id }]),
  ];
  const [picked, setPicked] = useState<string>(actions.length > 0 ? actionKey(actions[0]) : '');
  const [ban, setBan] = useState<string>('day');
  const [banReason, setBanReason] = useState(`Reported (${r.categories.map(categoryLabel).join(', ').toLowerCase()}) — report #${r.id}`);
  const watch = r.links?.watch ?? r.links?.room ?? null;
  const action = actions.find((a) => actionKey(a) === picked) ?? null;
  const banned = action?.kind === 'ban' || action?.kind === 'removeBan';

  async function run(what: () => Promise<{ note: string | null; warning?: string | null } | null>) {
    setBusy(true);
    setError(null);
    try {
      const out = await what();
      if (out) onChanged(out.note, out.warning ?? null);
    } catch (err) {
      if (err instanceof AuthRedirect) return;
      if (err instanceof ApiError && err.status === 409) {
        setError(`${err.message} The report has been refreshed.`);
        onChanged(null, null);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(false);
    }
  }

  const acknowledge = () =>
    run(async () => {
      await api.acknowledgeReport(r.id);
      return { note: `Acknowledged report #${r.id}. Re-paging stopped.` };
    });

  const dismiss = () =>
    run(async () => {
      await api.dismissReport(r.id, reason);
      return { note: `Dismissed report #${r.id}.` };
    });

  const violation = () =>
    run(async () => {
      const why = banReason.trim();
      if (!why) {
        setError('A reason is required: it is kept in the audit log.');
        return null;
      }
      if (!action) return null;
      const choice = BAN_CHOICES.find((c) => c.id === ban) ?? BAN_CHOICES[1];
      const expiresAt = expiryFromNow(choice.seconds, Date.now());
      switch (action.kind) {
        case 'remove':
          await api.removeReported(r.id);
          return { note: `Removed ${reportTarget(r)} from the room. They may join again.` };
        case 'removeBan':
          await api.removeAndBanReported(r.id, { reason: why, expiresAt });
          return { note: `Banned ${reportTarget(r)}'s address and removed them from the room.` };
        case 'kill':
          await api.kill(action.id, { reason: why, cooldownSeconds: killCooldownSeconds });
          return { note: `Ended ${action.id}.` };
        case 'ban': {
          const out = await killAndBan(api, action.id, { reason: why, expiresAt, ip: null });
          if (out.failure !== null) {
            setError(out.failure);
            onChanged(null, out.pending);
            return null;
          }
          return { note: out.pending ? null : out.summary, warning: out.pending };
        }
      }
    });

  const head = (
    <div className={panel.panelHead}>
      <div className={panel.panelTitle}>
        <h2>Report #{r.id}</h2>
        <StateBadge report={r} />
      </div>
      {narrow ? null : (
        <p className={panel.panelSub}>
          {r.count} {r.count === 1 ? 'report' : 'reports'} · last {formatInstant(r.lastReportAt)}
        </p>
      )}
    </div>
  );

  if (r.state === 'resolved') {
    return (
      <aside className={panel.panel} aria-label="Decision" data-layout={narrow ? 'phone' : 'desktop'}>
        {head}
        <div className={panel.panelBody}>
          <dl className={panel.facts}>
            {r.acknowledgedAt ? (
              <>
                <dt>Acknowledged</dt>
                <dd>
                  {formatInstant(r.acknowledgedAt)}
                  {r.acknowledgedBy ? ` by ${r.acknowledgedBy}` : ''}
                </dd>
              </>
            ) : null}
            <dt>Resolved</dt>
            <dd>
              {describeReportResolution(r)}
              {r.resolvedAt ? ` · ${formatInstant(r.resolvedAt)}` : ''}
              {r.resolvedBy ? ` · ${r.resolvedBy}` : ''}
            </dd>
          </dl>
          <p className={ui.dim}>Resolved reports are read-only. A new report about them opens a new one.</p>
        </div>
      </aside>
    );
  }

  const stepIndex = r.state === 'open' ? 0 : 1;
  return (
    <aside
      className={`${panel.panel} ${r.state === 'open' ? panel.panelUrgent : ''}`}
      aria-label="Decision"
      data-layout={narrow ? 'phone' : 'desktop'}
    >
      {head}
      {narrow ? null : (
        <ol className={panel.steps} aria-label="Progress">
          {['Look', 'Decide', 'Done'].map((label, i) => (
            <li
              key={label}
              aria-current={i === stepIndex ? 'step' : undefined}
              className={i === stepIndex ? panel.stepOn : i < stepIndex ? panel.stepDone : panel.step}
            >
              {i + 1} {label}
            </li>
          ))}
        </ol>
      )}
      <div className={panel.panelBody}>
        {error ? (
          <p className={ui.error} role="alert">
            {error}
          </p>
        ) : null}

        {r.state === 'open' ? (
          <div className={panel.stack}>
            {narrow ? null : (
              <p className={ui.sub}>
                {r.live ? 'Look at who or what was reported before deciding.' : 'The target is no longer live; it may come back.'}
              </p>
            )}
            {watch ? (
              <a
                className={`${panel.bigButton} ${ui.primary}`}
                href={watch}
                target="_blank"
                rel="noreferrer"
                aria-disabled={busy}
                onClick={() => void acknowledge()}
              >
                Watch &amp; acknowledge
              </a>
            ) : null}
            <button
              type="button"
              className={watch ? panel.quietButton : `${panel.bigButton} ${ui.primary}`}
              disabled={busy}
              onClick={() => void acknowledge()}
            >
              Acknowledge only
            </button>
            {narrow ? null : <p className={ui.dim}>Acknowledging stops the re-pages. It does not dismiss or end anything.</p>}
          </div>
        ) : null}

        {r.state === 'acknowledged' && step === 'decide' ? (
          <div className={panel.stack}>
            {narrow ? null : <p className={panel.question}>What did you find?</p>}
            <button type="button" className={panel.choice} disabled={busy} onClick={() => setStep('fine')}>
              <span className={panel.choiceTitle}>Not a violation</span>
              {narrow ? null : <span className={panel.choiceSub}>Dismiss the report</span>}
            </button>
            {r.targetKind === 'voiceUser' ? (
              <p className={ui.sub}>
                {reportTarget(r)} is on the voice server, not in gawk. Handle them in Mumble, then dismiss or leave
                this acknowledged.
              </p>
            ) : (
              <button
                type="button"
                className={`${panel.choice} ${panel.choiceDanger}`}
                disabled={busy || actions.length === 0}
                onClick={() => setStep('violation')}
              >
                <span className={panel.choiceTitle}>Violation</span>
                {narrow ? null : (
                  <span className={panel.choiceSub}>
                    {r.removable ? 'Remove them from the room, or end their broadcast; optionally ban' : 'End the broadcast, optionally ban'}
                  </span>
                )}
              </button>
            )}
            {watch && !narrow ? (
              <a className={panel.quietButton} href={watch} target="_blank" rel="noreferrer">
                {r.links?.watch ? 'Watch live' : 'Join the room'}
              </a>
            ) : null}
          </div>
        ) : null}

        {r.state === 'acknowledged' && step === 'fine' ? (
          <form
            className={panel.stack}
            onSubmit={(e) => {
              e.preventDefault();
              void dismiss();
            }}
          >
            <fieldset className={panel.fieldset}>
              <legend>Why dismiss it?</legend>
              <div className={panel.pills}>
                {REPORT_DISMISS_REASONS.map((d) => (
                  <label key={d.value} className={reason === d.value ? panel.pillOn : panel.pill}>
                    <input
                      type="radio"
                      name="report-dismiss-reason"
                      value={d.value}
                      checked={reason === d.value}
                      onChange={() => setReason(d.value)}
                    />
                    {d.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className={panel.formButtons}>
              <button type="button" disabled={busy} onClick={() => setStep('decide')}>
                Back
              </button>
              <button type="submit" className={ui.primary} disabled={busy}>
                Dismiss report #{r.id}
              </button>
            </div>
          </form>
        ) : null}

        {r.state === 'acknowledged' && step === 'violation' ? (
          <form
            className={panel.stack}
            onSubmit={(e) => {
              e.preventDefault();
              void violation();
            }}
          >
            <fieldset className={panel.fieldset}>
              <legend>What to do</legend>
              {actions.map((a) => (
                <label key={actionKey(a)} className={picked === actionKey(a) ? panel.optionDangerOn : panel.option}>
                  <input
                    type="radio"
                    name="report-action"
                    value={actionKey(a)}
                    checked={picked === actionKey(a)}
                    onChange={() => setPicked(actionKey(a))}
                  />
                  <span>
                    {actionLabel(a)}
                    {narrow ? null : <span className={panel.optionHint}>{actionHint(a, killCooldownSeconds)}</span>}
                  </span>
                </label>
              ))}
            </fieldset>
            {banned ? (
              <fieldset className={panel.fieldset}>
                <legend>Ban for</legend>
                <div className={panel.pills}>
                  {BAN_CHOICES.filter((c) => c.id !== 'cooldown').map((c) => (
                    <label key={c.id} className={ban === c.id ? panel.pillOn : panel.pill}>
                      <input type="radio" name="report-ban" value={c.id} checked={ban === c.id} onChange={() => setBan(c.id)} />
                      {c.label}
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}
            {action?.kind === 'removeBan' && !narrow ? (
              <p className={ui.caveat}>One address can be many people: an IP ban also blocks anyone sharing that NAT or network.</p>
            ) : null}
            <label className={panel.textField}>
              Reason (kept in the audit log)
              <input type="text" value={banReason} onChange={(e) => setBanReason(e.target.value)} />
            </label>
            <div className={panel.formButtons}>
              <button type="button" disabled={busy} onClick={() => setStep('decide')}>
                Back
              </button>
              <button type="submit" className={`${ui.danger} ${panel.confirmDanger}`} disabled={busy || !action}>
                {action ? actionLabel(action) : 'Choose an action'}
              </button>
            </div>
          </form>
        ) : null}
      </div>
    </aside>
  );
}

function actionLabel(a: Action): string {
  switch (a.kind) {
    case 'remove':
      return 'Remove from room';
    case 'removeBan':
      return 'Remove and ban';
    case 'kill':
      return `End ${a.id}`;
    case 'ban':
      return `End and ban ${a.id}`;
  }
}

function actionHint(a: Action, cooldownSeconds: number): string {
  switch (a.kind) {
    case 'remove':
      return 'Ends their session, camera and voice. They may join again.';
    case 'removeBan':
      return 'Bans their address first, then removes them, so they cannot rejoin.';
    case 'kill':
      return `Ends the broadcast with a ${formatDuration(cooldownSeconds * 1000)} cooldown`;
    case 'ban':
      return 'Ends the broadcast and bans its ID';
  }
}

function StateBadge({ report }: { report: ReportIncident }) {
  if (report.state === 'open') return <span className={ui.badgeBad}>open</span>;
  if (report.state === 'acknowledged') return <span className={ui.badgeWarn}>acknowledged</span>;
  return <span className={ui.badge}>{describeReportResolution(report)}</span>;
}
