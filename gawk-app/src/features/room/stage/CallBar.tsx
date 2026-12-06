// The call bar (R89, docs/93 D17, D18, §5.6): one place for "what am I
// sending". Microphone with its settings caret, Camera with its settings
// caret, Share screen, Deafen — centred in the footer, where the voice dock
// would otherwise sit. Only a room with cameras has it (OD16); every other
// room keeps today's dock, so the room view never mounts this there.
//
// Joining the room joined voice, listening (R91, docs/95 D6): while this
// browser only listens, the microphone's place holds a green Unmute, which
// restarts voice with the microphone (D7). Outside voice (it failed, is
// unavailable, or was left) the place holds Join voice, which joins
// listening directly. Like the dock, the bar does not fade with the chrome:
// it is the visible sign of what is live.

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import styles from './stage.module.css';
import voiceStyles from '../voice/voice.module.css';
import { IconButton } from '../../../ui/IconButton';
import { CameraIcon, CameraOffIcon, MicIcon, MicOffIcon, ScreenIcon, SwitchCameraIcon } from '../../../ui/Icons';
import {
  CAMERA_LABEL,
  CAMERA_SETTINGS_LABEL,
  MIRROR_LABEL,
  SWITCH_CAMERA_LABEL,
  cameraDeviceLabel,
  cameraFailureText,
  cameraToggleLabel,
} from '../camera/cameraCopy';
import { useRoomCamera, type RoomCamera } from '../camera/RoomCamera';
import { SHARE_SCREEN_LABEL, SHARING_STARTING_LABEL, STOP_SHARING_LABEL } from '../roomCopy';
import type { VoiceActions } from '../voice/useRoomVoice';
import { JOIN_VOICE_LABEL, UNMUTE_LABEL, failureText } from '../voice/voiceCopy';
import { useTouch } from '../../../lib/touch';
import { DeafenToggle, HoldToTalk, MicPopover, MicToggle } from '../voice/VoicePanel';
import { holdToTalkLabel } from '../voice/voicePrefs';
import { inVoice, useVoiceStore } from '../voice/voiceStore';
import { cameraIsOn, pressCamera } from './cameraButton';
import { BAR_GAP_PX, BAR_PADDING_PX, TOUCH_TARGET_PX } from './stagePeople';

// The Camera caret's popover: the camera to use and "Mirror my view". Voice
// has no microphone picker; the camera needs one from day one, because a
// laptop with two cameras and a phone with front and back are the common
// case (§5.6).
function CameraPopover({ camera }: { camera: RoomCamera }) {
  return (
    <div className={[voiceStyles.popover, styles.cameraPopover].join(' ')} role="dialog" aria-label={CAMERA_LABEL} data-testid="camera-popover">
      <strong className={voiceStyles.popoverTitle}>{CAMERA_LABEL}</strong>
      {camera.devices.length > 0 && (
        <div className={styles.deviceList} role="radiogroup" aria-label={CAMERA_LABEL}>
          {camera.devices.map((d, i) => (
            <button
              key={d.deviceId}
              type="button"
              role="radio"
              aria-checked={camera.deviceId === d.deviceId}
              className={styles.device}
              onClick={() => camera.selectDevice(d.deviceId)}
            >
              {cameraDeviceLabel(d.label, i)}
            </button>
          ))}
        </div>
      )}
      {camera.canSwitchFacing && (
        <button type="button" className={voiceStyles.linkBtn} onClick={camera.switchFacing}>
          {SWITCH_CAMERA_LABEL}
        </button>
      )}
      <label className={voiceStyles.audioCheck}>
        <input type="checkbox" role="switch" checked={camera.mirror} onChange={(e) => camera.setMirror(e.target.checked)} />
        {MIRROR_LABEL}
      </label>
    </div>
  );
}

interface Props {
  actions: VoiceActions;
  // The room has voice at all (a room may have cameras and no voice, D9).
  hasVoice: boolean;
  // Join voice: joins listening, directly (docs/95 D6).
  onJoinVoice: () => void;
  // Unmute, while listening (docs/95 D7): voice again, with the microphone.
  // Null where this browser cannot capture: it can only listen.
  onUnmute: (() => void) | null;
  // Share screen (D18, shared from the room itself since 2026-12-05); null
  // where it is not offered (already streaming, or the room's creator from a
  // native app).
  onShareScreen: (() => void) | null;
  // A screen shared from this room: 'busy' while the picker is open or the
  // share is connecting or ending, 'on' while live. The button becomes Stop
  // sharing; null is not sharing.
  sharing?: 'busy' | 'on' | null;
  onStopSharing?: () => void;
  // A side panel holds the right-hand column.
  panel: boolean;
  // CM6 (OD23, canvas P3): a phone. The bar sits on the band above the
  // footer; the microphone's settings are in the voice sheet, as they are
  // for today's thumb bar, so its caret goes, and Switch camera comes out of
  // the Camera popover into the bar. `raised`: the bottom sheet is open.
  narrow?: boolean;
  raised?: boolean;
  // The footer has no room for the bar (callBarLifted): it sits on the band
  // above the footer.
  lifted?: boolean;
  // What the room flashes at the bottom centre (a toast, "Tap for sound").
  // Drawn in a stack above the bar, wherever the bar is, so neither covers
  // the other.
  above?: ReactNode;
}

export function CallBar({
  actions,
  hasVoice,
  onJoinVoice,
  onUnmute,
  onShareScreen,
  sharing = null,
  onStopSharing,
  panel,
  narrow = false,
  raised = false,
  lifted = false,
  above,
}: Props) {
  const s = useVoiceStore();
  const touch = useTouch();
  const camera = useRoomCamera();
  const live = hasVoice && inVoice(s.phase);
  const canTalk = live && !s.listenOnly;
  const [popover, setPopover] = useState<'mic' | 'camera' | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const micCaretRef = useRef<HTMLButtonElement | null>(null);
  const cameraCaretRef = useRef<HTMLButtonElement | null>(null);
  // A popover left open never outlives what it belongs to.
  const shown = popover === 'mic' && (!canTalk || narrow) ? null : popover === 'camera' && !camera.canSend ? null : popover;

  // A press anywhere outside closes it; Escape closes back onto its caret.
  useEffect(() => {
    if (shown === null) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setPopover(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); // handled: a panel under it stays (useEscape)
      (shown === 'mic' ? micCaretRef : cameraCaretRef).current?.focus();
      setPopover(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [shown]);

  const on = cameraIsOn(camera);
  const failure = cameraFailureText(camera);
  // Why the last Unmute left this browser listening, in the microphone's
  // own failure words (voiceCopy's failureText).
  const micFailure = live && s.listenOnly && s.micFailure ? failureText({ error: s.micFailure }) : null;
  const cb = [styles.cb, styles.sq].join(' ');

  return (
    <div
      className={styles.barBand}
      data-panel={panel ? 'true' : 'false'}
      data-narrow={narrow ? 'true' : undefined}
      data-raised={raised ? 'true' : undefined}
      data-lifted={lifted && !narrow ? 'true' : undefined}
    >
      <div
        ref={rootRef}
        className={styles.bar}
        role="group"
        aria-label="Call controls"
        data-testid="call-bar"
        style={{ '--touch-target': `${TOUCH_TARGET_PX}px`, '--bar-gap': `${BAR_GAP_PX}px`, '--bar-pad': `${BAR_PADDING_PX}px` } as CSSProperties}
      >
        {/* The stack above the bar: the room's toast, then one line each for
            why the microphone and the camera are not on (permission denied,
            no device, the room's cap). */}
        {(above || failure || micFailure) && (
          <div className={styles.barAbove} data-testid="call-bar-above">
            {above}
            {micFailure && (
              <p className={styles.barNote} role="status" data-testid="mic-note">
                {micFailure}
              </p>
            )}
            {failure && (
              <p className={styles.barNote} role="status" data-testid="camera-note">
                {failure}
              </p>
            )}
          </div>
        )}
        {hasVoice && !live && (
          <button type="button" className={[styles.cb, styles.join].join(' ')} onClick={onJoinVoice}>
            <MicIcon /> {JOIN_VOICE_LABEL}
          </button>
        )}
        {live && s.phase !== 'connected' && <span className={voiceStyles.dockLabel}>Voice…</span>}
        {s.phase === 'connected' && live && s.listenOnly && onUnmute && (
          <button type="button" className={[styles.cb, styles.join].join(' ')} data-testid="unmute-button" onClick={onUnmute}>
            <MicOffIcon /> {UNMUTE_LABEL}
          </button>
        )}
        {s.phase === 'connected' && canTalk && s.talkMode === 'ptt' && (
          <HoldToTalk
            actions={actions}
            held={s.pttHeld}
            className={styles.hold}
            label={holdToTalkLabel(s.pttKey, s.pttHeld, touch)}
          />
        )}
        {/* A phone in push to talk: the hold button is the microphone. */}
        {canTalk && narrow && !(s.phase === 'connected' && s.talkMode === 'ptt') && <MicToggle actions={actions} s={s} className={cb} />}
        {canTalk && !narrow && (
          <span className={styles.split} data-open={shown === 'mic' ? 'true' : 'false'}>
            <MicToggle actions={actions} s={s} className={cb} />
            <IconButton
              ref={micCaretRef}
              label="Microphone settings"
              className={styles.caret}
              aria-haspopup="dialog"
              aria-expanded={shown === 'mic'}
              onClick={() => setPopover(shown === 'mic' ? null : 'mic')}
            >
              <span aria-hidden="true">▴</span>
            </IconButton>
          </span>
        )}
        {shown === 'mic' && (
          <MicPopover actions={actions} onOpenPanel={() => setPopover(null)} call />
        )}
        {/* No Camera button without the attach grant (D24) or in a browser
            that cannot capture and encode. */}
        {camera.canSend && (
          <span className={styles.split} data-open={shown === 'camera' ? 'true' : 'false'}>
            <IconButton
              label={cameraToggleLabel(on)}
              aria-pressed={on}
              className={cb}
              data-on={on ? 'true' : 'false'}
              data-testid="camera-button"
              onClick={() => pressCamera(camera)}
            >
              {on ? <CameraIcon /> : <CameraOffIcon />}
            </IconButton>
            <IconButton
              ref={cameraCaretRef}
              label={CAMERA_SETTINGS_LABEL}
              className={styles.caret}
              aria-haspopup="dialog"
              aria-expanded={shown === 'camera'}
              onClick={() => setPopover(shown === 'camera' ? null : 'camera')}
            >
              <span aria-hidden="true">▴</span>
            </IconButton>
          </span>
        )}
        {shown === 'camera' && <CameraPopover camera={camera} />}
        {/* Front ⇄ back. The controller swaps the track inside the one
            publisher session, so the broadcast and the roster entry stay. */}
        {narrow && camera.canSend && on && camera.canSwitchFacing && (
          <IconButton label={SWITCH_CAMERA_LABEL} className={cb} data-testid="switch-camera" onClick={camera.switchFacing}>
            <SwitchCameraIcon />
          </IconButton>
        )}
        {sharing !== null ? (
          <button
            type="button"
            className={[styles.cb, styles.share].join(' ')}
            data-on={sharing === 'on' ? 'true' : 'false'}
            disabled={sharing === 'busy'}
            data-testid="share-button"
            onClick={onStopSharing}
          >
            <ScreenIcon />{' '}
            <span className={styles.cbLabel}>{sharing === 'on' ? STOP_SHARING_LABEL : SHARING_STARTING_LABEL}</span>
          </button>
        ) : onShareScreen && (
          <button type="button" className={[styles.cb, styles.share].join(' ')} data-testid="share-button" onClick={onShareScreen}>
            <ScreenIcon /> <span className={styles.cbLabel}>{SHARE_SCREEN_LABEL}</span>
          </button>
        )}
        {live && <DeafenToggle actions={actions} s={s} className={cb} />}
      </div>
    </div>
  );
}
