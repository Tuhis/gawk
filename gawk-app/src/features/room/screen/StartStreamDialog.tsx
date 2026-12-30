import type { ReactNode } from 'react';
import styles from '../../broadcaster/broadcaster.module.css';
import { Button } from '../../../ui/Button';
import { GlassPanel } from '../../../ui/GlassPanel';
import { useEscape } from '../../../lib/useEscape';
import { useTouch } from '../../../lib/touch';
import { useSlowConnectHint } from '../../../lib/slowConnectHint';
import { unsupportedCopy } from '../../broadcaster/phoneCapture';
import { useCaptureGuidance } from '../../broadcaster/useCaptureGuidance';
import { AttachSecretPrompt } from '../AttachSecretPrompt';
import {
  CANCEL_LABEL,
  SHARING_STARTING_LABEL,
  START_DIALOG_BODY,
  START_DIALOG_BODY_PHONE,
  START_DIALOG_BODY_PHONE_SILENT,
  START_DIALOG_BUTTON,
  START_DIALOG_TITLE,
  START_JOINING,
} from '../roomCopy';
import type { RoomScreenShare } from './useRoomScreenShare';
import type { StartStream } from './useStartStream';

// The start of a stream as dialogs over the room (useStartStream): the room's
// secret where it needs one, then the click that opens the picker, then the
// wait while the stream connects. In a call the call bar shows that wait.
export function StartStreamDialog({
  start,
  share,
  capable,
}: {
  start: StartStream;
  share: RoomScreenShare;
  capable: boolean;
}) {
  if (start.step === 'secret' || start.step === 'checking') {
    return (
      <AttachSecretPrompt
        beforeStart
        checking={start.step === 'checking'}
        error={start.error}
        onSubmit={start.submitSecret}
        onCancel={start.cancel}
      />
    );
  }
  if (start.step === 'ready') return <ReadyCard start={start} />;
  if (start.step === 'unsupported') return <UnsupportedCard onCancel={start.cancel} />;
  // While the browser asks what to share, share.prompt says so.
  if (!capable && share.phase === 'starting' && share.prompt === null) return <Starting onCancel={share.cancel} />;
  return null;
}

function Card({ title, onCancel, children }: { title: string; onCancel: () => void; children: ReactNode }) {
  useEscape(true, onCancel);
  return (
    <>
      <div className={styles.scrim} onClick={onCancel} />
      <div className={styles.modalCenter}>
        <GlassPanel
          className={`${styles.modal} ${styles.startModal}`}
          role="dialog"
          aria-modal="true"
          aria-label={START_DIALOG_TITLE}
          data-testid="start-stream-dialog"
        >
          <h2 className={styles.modalTitle}>{title}</h2>
          {children}
          <Button variant="ghost" onClick={onCancel}>
            {CANCEL_LABEL}
          </Button>
        </GlassPanel>
      </div>
    </>
  );
}

// After a secret: one more click, which the picker opens in.
function ReadyCard({ start }: { start: StartStream }) {
  const touch = useTouch();
  const { guidance } = useCaptureGuidance();
  const phoneBody = guidance === 'unsupported' ? START_DIALOG_BODY_PHONE_SILENT : START_DIALOG_BODY_PHONE;
  return (
    <Card title={START_DIALOG_TITLE} onCancel={start.cancel}>
      <p className={styles.cardText}>{touch ? phoneBody : START_DIALOG_BODY}</p>
      <Button className={styles.startBtn} onClick={start.start} disabled={!start.canStart}>
        {start.canStart ? START_DIALOG_BUTTON : START_JOINING}
      </Button>
    </Card>
  );
}

function UnsupportedCard({ onCancel }: { onCancel: () => void }) {
  const { sendPageToComputer, pageLinkCopied } = useCaptureGuidance();
  const copy = unsupportedCopy(navigator.userAgent);
  return (
    <Card title={copy.title} onCancel={onCancel}>
      <p className={styles.cardText}>{copy.body}</p>
      <Button className={styles.startBtn} onClick={sendPageToComputer}>
        Send this page to a computer
      </Button>
      {pageLinkCopied && (
        <p className={styles.note} role="status">
          Link copied
        </p>
      )}
    </Card>
  );
}

// The relay may take long to answer, and this covers the room's own Leave.
function Starting({ onCancel }: { onCancel: () => void }) {
  useEscape(true, onCancel);
  const slowHint = useSlowConnectHint(true, false);
  return (
    <>
      <div className={styles.scrim} />
      <div className={styles.modalCenter}>
        <GlassPanel className={`${styles.modal} ${styles.startModal}`} role="dialog" aria-label={SHARING_STARTING_LABEL}>
          <div className={styles.spinner} aria-hidden="true" />
          <div role="status">
            <p className={styles.cardText}>{SHARING_STARTING_LABEL}</p>
            {slowHint && <p className={styles.cardText}>{slowHint}</p>}
          </div>
          <Button variant="ghost" onClick={onCancel}>
            {CANCEL_LABEL}
          </Button>
        </GlassPanel>
      </div>
    </>
  );
}
