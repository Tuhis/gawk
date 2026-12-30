// What the page says while the browser's own share prompt waits for an answer
// (UX review 2026-12-29): the start card's content, and a dialog over a room.
import { Button } from '../../ui/Button';
import { GlassPanel } from '../../ui/GlassPanel';
import { ScreenIcon } from '../../ui/Icons';
import { useTouch } from '../../lib/touch';
import { PICKER_WAIT_LOST, PICKER_WAIT_TITLE, audioGuidanceForBrowser, pickerWaitText } from './captureGuidance';
import styles from './broadcaster.module.css';

export function PickerWait() {
  const touch = useTouch();
  return (
    <div className={styles.pickerWait} role="status">
      <span className={styles.pickerWaitIcon} aria-hidden="true">
        <ScreenIcon />
      </span>
      <h2 className={styles.title}>{PICKER_WAIT_TITLE}</h2>
      <p className={styles.pickerWaitText}>{pickerWaitText(audioGuidanceForBrowser(), touch)}</p>
      {!touch && <p className={styles.cardText}>{PICKER_WAIT_LOST}</p>}
    </div>
  );
}

// Over a room, where a call may be going on: Cancel gives it back even when
// the browser's prompt is lost and never answers.
export function PickerWaitModal({ onCancel }: { onCancel: () => void }) {
  return (
    <>
      <div className={styles.scrim} />
      <div className={styles.modalCenter}>
        <GlassPanel className={styles.modal} role="dialog" aria-label={PICKER_WAIT_TITLE}>
          <PickerWait />
          <div className={styles.modalActions}>
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </GlassPanel>
      </div>
    </>
  );
}
