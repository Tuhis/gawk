import type { Participant, SummaryCell } from '../lib/calls.ts';
import {
  cameraCell,
  facesCell,
  participantClient,
  screensCell,
  sessionLabel,
  topVerdict,
  voiceCell,
} from '../lib/calls.ts';
import { hhmm } from '../lib/format.ts';
import { SeverityBadge } from '../components/SeverityBadge.tsx';
import { href } from '../router/router.ts';
import styles from './CallParticipants.module.css';
import view from './view.module.css';

// R93 (docs/97 D12, board 4): a call's room page, one card per participant.
// A participant is one chain (one page load), numbered in join order — the
// page never names anyone (D14). Every number comes from lib/calls.ts; this
// file only lays it out.

function span(p: Participant): string {
  if (!p.firstStartMs) return '';
  if (p.live) return `${hhmm(p.firstStartMs)}–live`;
  return p.lastEndMs ? `${hhmm(p.firstStartMs)}–${hhmm(p.lastEndMs)}` : hhmm(p.firstStartMs);
}

function Cell({ label, cell }: { label: string; cell: SummaryCell }) {
  return (
    <div className={styles.cell}>
      <span className={styles.label}>{label}</span>
      <span className={`${styles.value} ${cell.none ? styles.quiet : ''} ${cell.tone === 'warn' ? styles.warn : ''}`}>
        {cell.value}
      </span>
      <span className={`${styles.sub} ${cell.none ? styles.quiet : ''}`}>{cell.sub}</span>
    </div>
  );
}

export function CallParticipants({ participants }: { participants: Participant[] }) {
  return (
    <>
      {participants.map((p) => {
        const top = topVerdict(p.rows);
        const who = [participantClient(p), span(p)].filter(Boolean).join(' · ');
        return (
          <section key={p.key} className={`${view.panel} ${view.panelClip}`} aria-label={`participant ${p.n}`}>
            <div className={styles.head}>
              <SeverityBadge severity={p.severity} />
              <h2 className={styles.name}>Participant {p.n}</h2>
              {who && <span className={view.dim}>{who}</span>}
            </div>
            <div className={styles.cells}>
              <Cell label="Voice heard" cell={voiceCell(p.rows)} />
              <Cell label="Camera sent" cell={cameraCell(p.rows)} />
              <Cell label="Faces watched" cell={facesCell(p.rows)} />
              <Cell label="Screens watched" cell={screensCell(p.rows)} />
            </div>
            {top && (
              <p className={`${styles.finding} ${styles[top.severity] ?? ''}`}>
                <SeverityBadge severity={top.severity} compact />{' '}
                {top.rule && <span className={view.mono}>{top.rule} · </span>}
                {top.verdict}
              </p>
            )}
            <div className={styles.sessions}>
              <span>Sessions:</span>
              {p.rows.map((r) => (
                <a key={r.sessionId} className={view.mono} href={href('session', r.sessionId)} title={r.sessionId}>
                  {sessionLabel(r)}
                </a>
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}
