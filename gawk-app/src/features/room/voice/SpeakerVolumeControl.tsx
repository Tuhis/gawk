import styles from './voice.module.css';
import { VolumeControl } from '../../../ui/VolumeControl';
import { MAX_SPEAKER_VOLUME } from './voicePrefs';
import type { SpeakerVolume } from './useSpeakerVolume';

// The slider, mute and percentage of one person's volume (useSpeakerVolume):
// on their roster row and in their face's menu.
export function SpeakerVolumeControl({ label, value }: { label: string; value: SpeakerVolume }) {
  const { volume, muted, pct, setVolume, setMuted } = value;
  return (
    <div className={styles.rowVolume}>
      <VolumeControl
        compact={false}
        max={MAX_SPEAKER_VOLUME}
        label={`Volume of ${label}`}
        muteLabel={`Mute ${label} for you`}
        unmuteLabel={`Unmute ${label}`}
        volume={volume}
        muted={muted}
        onVolume={setVolume}
        onMutedChange={setMuted}
      />
      {/* The value is the way back to 100 %; amber while boosted. */}
      <button
        type="button"
        className={styles.volumeValue}
        data-boost={pct > 100 ? 'true' : 'false'}
        aria-label={`${label} at ${pct}%: back to 100%`}
        title="Back to 100%"
        onClick={() => setVolume(1)}
      >
        {pct}%
      </button>
    </div>
  );
}
