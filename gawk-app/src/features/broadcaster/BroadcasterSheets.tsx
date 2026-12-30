import { useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import styles from './broadcaster.module.css';
import { LadderPicker } from '../stream/LadderPicker';
import { DeliveryPicker } from '../stream/DeliveryPicker';
import { EncoderSettingsPanel } from '../stream/EncoderSettingsPanel';
import { Button } from '../../ui/Button';
import { GlassPanel } from '../../ui/GlassPanel';
import { IconButton } from '../../ui/IconButton';
import { CloseIcon } from '../../ui/Icons';
import type { BroadcastSessionLike } from '../../transport/broadcaster';
import { allowCustomRelays } from '../../config';
import { useBroadcastSettingsStore } from '../../state/broadcastSettingsStore';
import { relayHost } from '../../lib/relayUrl';
import { AUDIO_SETTINGS, AUDIO_SETTINGS_TOUCH } from './captureGuidance';
import type { CaptureGuidance } from './useCaptureGuidance';

// The settings sheet: the room, stream quality, audio's status, the server
// and the encoder.
export function SettingsSheet({
  onClose,
  room,
  supportMatrix,
  codecMatrices,
  pipelineRef,
  touch,
  guidance,
  resolvedServerUrl,
  running,
  onChangeServer,
}: {
  onClose: () => void;
  room: ReactNode;
  supportMatrix: ComponentProps<typeof LadderPicker>['matrix'];
  codecMatrices: ComponentProps<typeof EncoderSettingsPanel>['codecMatrices'];
  pipelineRef: RefObject<BroadcastSessionLike | null>;
  touch: boolean;
  guidance: CaptureGuidance['guidance'];
  resolvedServerUrl: string;
  running: boolean;
  // Absent in a room: the room is on this server, so it can't change here.
  onChangeServer?: () => void;
}) {
  const [advancedOpen] = useState(() => {
    const s = useBroadcastSettingsStore.getState();
    return s.hwPreference !== 'auto' || s.bitrateOverride !== null || s.codecOverride !== null;
  });
  return (
    <>
      <div className={styles.scrim} onClick={onClose} />
      <GlassPanel className={styles.settings} role="dialog" aria-label="Settings">
        <div className={styles.settingsHead}>
          <span>Settings</span>
          <IconButton label="Close" onClick={onClose}>
            <CloseIcon />
          </IconButton>
        </div>

        {room}

        <section className={styles.group}>
          <h3 className={styles.groupTitle}>Stream quality</h3>
          <LadderPicker
            matrix={supportMatrix}
            onChange={(res, fps) => pipelineRef.current?.setLadder(res, fps)}
          />
          <DeliveryPicker onChange={(delivery) => pipelineRef.current?.setDelivery(delivery)} />
        </section>

        {/* A read-only echo of the browser-aware audio status: audio is
            always captured, so there is no setting to offer here. */}
        <section className={styles.group}>
          <h3 className={styles.groupTitle}>Audio</h3>
          <p className={styles.settingsAudioNote}>{(touch ? AUDIO_SETTINGS_TOUCH : AUDIO_SETTINGS)[guidance]}</p>
        </section>

        {onChangeServer && allowCustomRelays() && (
          <section className={styles.group}>
            <h3 className={styles.groupTitle}>Server</h3>
            <p className={styles.settingsAudioNote}>
              Broadcasting to {relayHost(resolvedServerUrl)}
            </p>
            <Button
              variant="secondary"
              disabled={running}
              onClick={onChangeServer}
            >
              Change server…
            </Button>
          </section>
        )}

        {/* Encoder controls, last and folded: the automatic choice is right
            for nearly everyone. Open when something in it was changed, so a
            forgotten override is seen. */}
        <details className={styles.advanced} open={advancedOpen}>
          <summary>
            <h3 className={styles.groupTitle}>Advanced</h3>
          </summary>
          <EncoderSettingsPanel
            codecMatrices={codecMatrices}
            onChange={(settings) => pipelineRef.current?.setEncoderSettings(settings)}
          />
        </details>

        <div className={styles.settingsFoot}>
          {/* A new tab: leaving this page would end a live stream. */}
          <a href="#/terms" target="_blank" rel="noopener noreferrer">
            Terms of use
          </a>
        </div>
      </GlassPanel>
    </>
  );
}
