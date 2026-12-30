import type { ReactNode } from 'react';
import { Button } from './Button';
import { GlassPanel } from './GlassPanel';
import { IconButton } from './IconButton';
import { CloseIcon } from './Icons';
import { QrCode } from './QrCode';
import styles from './InviteCard.module.css';

// "Get someone in": a link to copy, and the same link as a QR code for a
// phone pointed at this screen. A call's card (docs/95 §5.4) and a live
// stream's (UX review 2026-12-29) are this one card.
export function InviteCard({
  title,
  code,
  link,
  copyLabel,
  onCopy,
  shareLabel,
  onShare,
  scan,
  onClose,
  children,
}: {
  title: string;
  // Shown large, to read out, where the screen promised a code.
  code?: string;
  link: string;
  copyLabel: string;
  onCopy: () => void;
  shareLabel: string;
  // Null: this browser has no share sheet to offer.
  onShare: (() => void) | null;
  // Null on a phone, which already holds the link.
  scan: { label: string; title: string; body: string } | null;
  onClose?: () => void;
  // What the link gives, under everything.
  children: ReactNode;
}) {
  return (
    <GlassPanel className={styles.card} data-testid="invite-card">
      {onClose && (
        <IconButton label="Close" className={styles.close} onClick={onClose}>
          <CloseIcon />
        </IconButton>
      )}
      <h2 className={styles.title}>{title}</h2>
      {code !== undefined && (
        <code className={styles.code} data-testid="invite-code">
          {code}
        </code>
      )}
      <p className={styles.link} data-testid="invite-link">
        {link}
      </p>
      <div className={styles.actions}>
        <Button onClick={onCopy}>{copyLabel}</Button>
        {onShare !== null && (
          <Button variant="secondary" onClick={onShare}>
            {shareLabel}
          </Button>
        )}
      </div>
      {scan !== null && (
        <div className={styles.scan} data-testid="invite-scan">
          <QrCode text={link} label={scan.label} />
          <div>
            <strong className={styles.scanTitle}>{scan.title}</strong>
            <p className={styles.scanText}>{scan.body}</p>
          </div>
        </div>
      )}
      {children}
    </GlassPanel>
  );
}
