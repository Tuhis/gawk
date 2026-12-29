// R100 (docs/103 §5.6, OD24): #/blocked, the people and streams this browser
// blocked, grouped by server, each with Unblock. A block lives here until
// it is unblocked; nothing prunes it.

import { Button } from '../../ui/Button';
import { GlassPanel } from '../../ui/GlassPanel';
import { HomeIcon } from '../../ui/Icons';
import { HOME } from '../../routing';
import { serverHost, useBlockStore, type BlockEntry } from './blockStore';
import { BLOCKED_EMPTY, BLOCKED_PAGE_TITLE, UNBLOCK_LABEL, streamName } from './reportCopy';
import styles from './report.module.css';

function entryName(e: BlockEntry): string {
  if (e.nickname.trim() !== '') return e.nickname;
  return e.broadcastIds.length > 0 ? streamName(e.broadcastIds[0]) : '?';
}

function when(at: number): string {
  try {
    return new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return new Date(at).toISOString();
  }
}

export function BlockedPage() {
  const entries = useBlockStore((s) => s.entries);
  const unblock = useBlockStore((s) => s.unblock);
  const servers = [...new Set(entries.map((e) => e.server))];

  return (
    <div className={styles.page}>
      <GlassPanel className={styles.pageCard}>
        <div className={styles.pageHead}>
          <h1 className={styles.title}>{BLOCKED_PAGE_TITLE}</h1>
          <Button variant="ghost" onClick={() => (window.location.hash = HOME)}>
            <HomeIcon /> Home
          </Button>
        </div>
        {entries.length === 0 ? (
          <p className={styles.help}>{BLOCKED_EMPTY}</p>
        ) : (
          servers.map((server) => (
            <section key={server} className={styles.server} aria-label={serverHost(server)}>
              <h2 className={styles.serverHost}>{serverHost(server)}</h2>
              <ul className={styles.list}>
                {entries
                  .filter((e) => e.server === server)
                  .map((e) => (
                    <li key={e.id} className={styles.entry} data-testid="blocked-entry">
                      <span className={styles.entryMain}>
                        <span className={styles.entryName}>{entryName(e)}</span>
                        <span className={styles.entryWhen}>{when(e.at)}</span>
                      </span>
                      <button
                        type="button"
                        className={styles.unblock}
                        aria-label={`${UNBLOCK_LABEL} ${entryName(e)}`}
                        onClick={() => unblock(e.id)}
                      >
                        {UNBLOCK_LABEL}
                      </button>
                    </li>
                  ))}
              </ul>
            </section>
          ))
        )}
      </GlassPanel>
    </div>
  );
}
