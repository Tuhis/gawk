import type { ReactNode, RefObject } from 'react';
import styles from './room.module.css';
import { IconButton } from '../../ui/IconButton';
import { VolumeControl } from '../../ui/VolumeControl';
import {
  FitIcon,
  FocusIcon,
  FullscreenExitIcon,
  FullscreenIcon,
  GridIcon,
  LeaveIcon,
  MoreIcon,
  StatsIcon,
} from '../../ui/Icons';
import { presetLabel, type PresetId } from '../viewer/playbackPresets';
import { ALL_SCREENS_LABEL, LEAVE_HOSTED_TITLE, LEAVE_LABEL, ONE_BIG_LABEL, SCREENS_LABEL } from './roomCopy';
import type { CallScreens, RoomMode, RoomVisibility } from './roomPrefs';
import type { NumberedStream } from './roomVisibility';
import { VisibilityControl } from './VisibilityControl';

type MenuAt = { x: number; y: number } | null;

export interface RoomFooterProps {
  showChrome: boolean;
  sideOpen: boolean;
  // The What to show popover is open: the footer rises over the voice band.
  visOpen: boolean;
  onVisOpenChange: (open: boolean) => void;
  // The voice slot (VoiceDock / VoiceInvite in the row), or null.
  voiceSlot: ReactNode;
  voiceCentred: boolean;
  footerRef: RefObject<HTMLDivElement | null>;
  footerLeftRef: RefObject<HTMLDivElement | null>;
  footerRightRef: RefObject<HTMLDivElement | null>;
  capable: boolean;
  screensSwitch: boolean;
  callScreens: CallScreens;
  setCallScreens: (next: CallScreens) => void;
  mode: RoomMode;
  setMode: (next: RoomMode) => void;
  visibility: RoomVisibility;
  streams: NumberedStream[];
  shownIds: Set<string>;
  ownId: string | null;
  preview: boolean;
  onVisibility: (v: RoomVisibility) => void;
  onToggleStream: (id: string) => void;
  compact: boolean;
  preset: PresetId;
  presetMenu: MenuAt;
  setPresetMenu: (at: MenuAt) => void;
  presetButtonRef: RefObject<HTMLButtonElement | null>;
  masterVolume: number;
  masterMuted: boolean;
  setMaster: (v: number) => void;
  muteMaster: (m: boolean) => void;
  setMasterOpen: (open: boolean) => void;
  footerActions: ReactNode;
  footerExit: ReactNode;
  statsShown: boolean;
  statsOpen: boolean;
  toggleStats: () => void;
  menuOpen: boolean;
  setMenu: (at: MenuAt) => void;
  menuButtonRef: RefObject<HTMLButtonElement | null>;
  isFullscreen: boolean;
  toggleFullscreen: () => void;
  leaveRoom: () => void;
}

// The room's footer: what the stage shows and how on the left, sound and
// the actions every stage view shares on the right, voice between them.
export function RoomFooter({
  showChrome,
  sideOpen,
  visOpen,
  onVisOpenChange,
  voiceSlot,
  voiceCentred,
  footerRef,
  footerLeftRef,
  footerRightRef,
  capable,
  screensSwitch,
  callScreens,
  setCallScreens,
  mode,
  setMode,
  visibility,
  streams,
  shownIds,
  ownId,
  preview,
  onVisibility,
  onToggleStream,
  compact,
  preset,
  presetMenu,
  setPresetMenu,
  presetButtonRef,
  masterVolume,
  masterMuted,
  setMaster,
  muteMaster,
  setMasterOpen,
  footerActions,
  footerExit,
  statsShown,
  statsOpen,
  toggleStats,
  menuOpen,
  setMenu,
  menuButtonRef,
  isFullscreen,
  toggleFullscreen,
  leaveRoom,
}: RoomFooterProps) {
  return (
    <div
      className={[styles.footer, showChrome ? '' : styles.footerHidden].join(' ')}
      data-panel={sideOpen ? 'true' : 'false'}
      // The What to show popover opens over the voice dock's band.
      data-raised={visOpen ? 'true' : undefined}
      // Voice in the row with room to spare: the footer centres it
      // (room.module.css); otherwise it sits evenly between the groups.
      data-voice={voiceSlot && voiceCentred ? 'centre' : undefined}
      data-hosted={footerExit ? 'true' : undefined}
      data-testid="room-footer"
      ref={footerRef}
    >
      <div ref={footerLeftRef} className={styles.footerLeft}>
        {/* R91 (docs/95 OD8, D8): a room with cameras arranges its own
            stage. With two or more screens on it, this is the one choice:
            all of them, or one big. Not on a phone, which is Focus only. */}
        {screensSwitch && (
          <div className={styles.segment} role="radiogroup" aria-label={SCREENS_LABEL} data-testid="call-screens">
            <button
              type="button"
              role="radio"
              aria-checked={callScreens === 'all'}
              className={styles.segmentBtn}
              onClick={() => setCallScreens('all')}
            >
              <FitIcon /> <span className={styles.segmentLabel}>{ALL_SCREENS_LABEL}</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={callScreens === 'one'}
              className={styles.segmentBtn}
              onClick={() => setCallScreens('one')}
            >
              <FocusIcon /> <span className={styles.segmentLabel}>{ONE_BIG_LABEL}</span>
            </button>
          </div>
        )}
        {/* Dimmed under None: the layout is kept, nothing is laid out
            (picking one leaves None, D8). Not in a room with cameras. */}
        {!capable && (
          <div
            className={styles.segment}
            role="radiogroup"
            aria-label="Layout"
            data-dim={visibility === 'none' ? 'true' : undefined}
          >
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'grid'}
              className={styles.segmentBtn}
              onClick={() => setMode('grid')}
            >
              <GridIcon /> <span className={styles.segmentLabel}>Grid</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'fit'}
              className={styles.segmentBtn}
              onClick={() => setMode('fit')}
              title="Size each stream to its own shape"
            >
              <FitIcon /> <span className={styles.segmentLabel}>Fit</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'focus'}
              className={styles.segmentBtn}
              onClick={() => setMode('focus')}
            >
              <FocusIcon /> <span className={styles.segmentLabel}>Focus</span>
            </button>
          </div>
        )}
        <VisibilityControl
          visibility={visibility}
          streams={streams}
          shownIds={shownIds}
          ownId={ownId}
          preview={preview}
          open={visOpen}
          onOpenChange={onVisOpenChange}
          onVisibility={onVisibility}
          onToggle={onToggleStream}
        />
        {/* A phone picks the quality from ⋮ (F16): the pill showed "B…". */}
        {!compact && (
          <button
            ref={presetButtonRef}
            type="button"
            className={styles.presetPill}
            aria-haspopup="menu"
            aria-expanded={presetMenu != null}
            aria-label={`Playback quality: ${presetLabel(preset)}`}
            onClick={(e) => {
              if (presetMenu) {
                setPresetMenu(null);
                return;
              }
              const r = e.currentTarget.getBoundingClientRect();
              setMenu(null);
              setPresetMenu({ x: r.right, y: r.top - 6 });
            }}
          >
            <span className={styles.presetLabel}>{presetLabel(preset)}</span>
            <span className={styles.presetCaret} aria-hidden="true">
              ▾
            </span>
          </button>
        )}
      </div>
      {voiceSlot}
      <div ref={footerRightRef} className={styles.footerRight}>
        <VolumeControl
          className={styles.master}
          compact={compact}
          label="Master volume"
          muteLabel="Mute all"
          unmuteLabel="Unmute all"
          volume={masterVolume}
          muted={masterMuted}
          onVolume={setMaster}
          onMutedChange={muteMaster}
          onOpenChange={setMasterOpen}
        />
        {/* The shared order on every stage view: … stats · settings · ⋮ ·
            fullscreen · exit. A host (the broadcaster) adds its stats and
            settings before ⋮ and Stop beside Leave. */}
        {footerActions}
        {statsShown && (
          <IconButton
            label={statsOpen ? 'Hide stats' : 'Show stats'}
            className={styles.statsBtn}
            onClick={toggleStats}
          >
            <StatsIcon />
          </IconButton>
        )}
        <IconButton
          ref={menuButtonRef}
          label="More options"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(e) => {
            if (menuOpen) {
              setMenu(null);
              return;
            }
            const r = e.currentTarget.getBoundingClientRect();
            setPresetMenu(null);
            setMenu({ x: r.right, y: r.top - 6 });
          }}
        >
          <MoreIcon />
        </IconButton>
        {/* On a phone the footer has no width to spare: fullscreen is in
            ⋮ there, as it always is. */}
        <IconButton
          label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          className={styles.fullscreenBtn}
          onClick={() => toggleFullscreen()}
        >
          {isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
        </IconButton>
        {footerExit}
        {/* A room with cameras leaves from its call bar (docs/95 OD11). */}
        {!capable && (
          // Beside a host's Stop, Leave only takes the stream out of the
          // room: two red exits side by side read as one.
          <IconButton
            label={LEAVE_LABEL}
            title={footerExit ? LEAVE_HOSTED_TITLE : LEAVE_LABEL}
            tone={footerExit ? undefined : 'danger'}
            onClick={leaveRoom}
          >
            <LeaveIcon />
          </IconButton>
        )}
      </div>
    </div>
  );
}
