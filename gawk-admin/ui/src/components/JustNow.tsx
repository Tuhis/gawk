import { useCallback } from 'react';

import type { BroadcastsPage, EventPage } from '../api/types.ts';
import { useApi } from '../auth/AuthContext.tsx';
import { formatInstant } from '../lib/format.ts';
import { useLoader } from '../lib/useLoader.ts';
import { href } from '../router/router.ts';
import ui from '../styles/ui.module.css';

/** What counts as news. A participant's own changes are too frequent to be. */
const TYPES = [
  'broadcast.started',
  'broadcast.ended',
  'room.opened',
  'room.participant_joined',
  'room.participant_left',
] as const;
const SHOWN = 5;
const WINDOW_MS = 15 * 60_000;

/**
 * The last few starts, ends, joins and departures (R103, docs/106 D5), from
 * the stored activity. Mounted only when the deployment has an event bus.
 *
 * The broadcasts table does not depend on events, so when some may be missing
 * only this line says so. It never reads as a quiet fleet.
 */
export function JustNow({
  state,
  refreshMs,
}: {
  state: NonNullable<BroadcastsPage['activity']>['state'];
  refreshMs: number;
}) {
  const api = useApi();
  const load = useCallback(() => api.events(undefined, SHOWN, 'activity', TYPES), [api]);
  const { data, loadedAt, error } = useLoader<EventPage>(load, refreshMs);
  const recent = (data?.events ?? []).filter((e) => loadedAt - Date.parse(e.occurredAt) <= WINDOW_MS);
  const incomplete = state !== 'ok' || error !== null;
  return (
    <section className={`${ui.panel} ${ui.justNow}`} aria-label="Just now">
      <strong>Just now</strong>
      {incomplete ? <span className={ui.caution}>Recent events may be missing.</span> : null}
      {recent.map((e) => (
        <span key={e.id}>
          <time className={`${ui.mono} ${ui.dim}`} dateTime={e.occurredAt} title={formatInstant(e.occurredAt)}>
            {new Date(e.occurredAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </time>{' '}
          {e.summary || e.type}
        </span>
      ))}
      {data !== null && recent.length === 0 && !incomplete ? (
        <span className={ui.dim}>Nothing in the last 15 minutes.</span>
      ) : null}
      <span className={ui.spacer} />
      <a href={href('events')}>All events</a>
    </section>
  );
}
