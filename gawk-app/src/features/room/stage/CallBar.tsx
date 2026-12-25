// The call bar (R89, docs/93 D17, D18, §5.6; R91, docs/95 D10): one place for
// "what am I sending", and the way out. Microphone with its settings caret,
// Camera with its settings caret, Share screen with its arrow, Deafen, then
// Leave, set apart — centred in the footer, where the voice dock would
// otherwise sit. Only a room with cameras has it (OD16); every other room
// keeps today's dock, so the room view never mounts this there.
//
// Joining the room joined voice, listening (docs/95 D6): while this browser
// only listens, the microphone's place holds a green Unmute, which restarts
// voice with the microphone (D7). Outside voice (it failed, is unavailable,
// or was left) the place holds Join voice, which joins listening directly.
//
// The bar fades with the room's chrome (docs/95 OD7), which docs/93 D17's
// bar never did: your own circle (SelfFace.tsx) carries the microphone's
// state and never fades. Whatever is open from the bar or drawn above it
// keeps the chrome up (onBusyChange).

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import styles from './stage.module.css';
import voiceStyles from '../voice/voice.module.css';
import { ContextMenu, type MenuItem } from '../../../ui/ContextMenu';
import { IconButton } from '../../../ui/IconButton';
import { CameraIcon, CameraOffIcon, LeaveIcon, MicIcon, MicOffIcon, PeopleIcon, ScreenIcon, SwitchCameraIcon } from '../../../ui/Icons';
import askStyles from '../ask/ask.module.css';
import {
  CAMERA_LABEL,
  CAMERA_NOTICE,
  CAMERA_SETTINGS_LABEL,
  MIRROR_LABEL,
  SWITCH_CAMERA_LABEL,
  cameraDeviceLabel,
  cameraFailureText,
  cameraToggleLabel,
} from '../camera/cameraCopy';
import { useRoomCamera, type RoomCamera } from '../camera/RoomCamera';
import { CHANGE_AREA_LABEL, PART_OF_SCREEN_LABEL } from '../../area/areaCopy';
import {
  LEAVE_LABEL,
  MORE_SHARE_LABEL,
  OBS_CANCEL_LABEL,
  OBS_PAGE_LABEL,
  OBS_PROBLEM_LABEL,
  OBS_WAITING_LABEL,
  SHARE_FROM_BROWSER_LABEL,
  SHARE_FROM_DESKTOP_LABEL,
  SHARE_FROM_OBS_LABEL,
  SHARE_SCREEN_LABEL,
  SHARING_STARTING_LABEL,
  STOP_SHARING_LABEL,
  peopleWaitingLabel,
} from '../roomCopy';
import type { VoiceActions } from '../voice/useRoomVoice';
import { JOIN_VOICE_LABEL, UNMUTE_LABEL, failureText } from '../voice/voiceCopy';
import { useTouch } from '../../../lib/touch';
import { DeafenToggle, HoldToTalk, MicPopover, MicToggle } from '../voice/VoicePanel';
import { holdToTalkLabel } from '../voice/voicePrefs';
import { inVoice, useVoiceStore } from '../voice/voiceStore';
import { cameraIsOn, pressCamera } from './cameraButton';
import { BAR_GAP_PX, BAR_PADDING_PX, PHONE_BAR_MAX_CONTROLS, TOUCH_TARGET_PX, phoneBarFits } from './stagePeople';

// What is open from the bar: the Microphone or the Camera popover, or the
// Share arrow's menu. One at a time; the room view holds it, so its ⋮ can
// open the microphone's on a phone, whose bar has no room for that caret.
export type BarPopover = 'mic' | 'camera' | 'share' | 'obs';

// R99 (docs/102 §5.1): armed for OBS and not live. The Share button reads
// Waiting for OBS (or that OBS has a problem) and opens this.
export interface BarObs {
  problem: boolean;
  title: string;
  body: string;
  // The OBS page, in a new tab.
  pageHref: string;
  onCancel: () => void;
}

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
      {/* Who sees the camera: the sentence the join card carried, where the
          camera's settings are now that there is no join card (docs/95 D15). */}
      <p className={voiceStyles.noticeLine} data-testid="camera-notice">
        {CAMERA_NOTICE}
      </p>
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
  // where it is not offered (already streaming).
  onShareScreen: (() => void) | null;
  // R102 (docs/105): the Share arrow's "Share part of a screen", and while one
  // is shared the arrow's "Change area". Null where not offered.
  onSharePart?: (() => void) | null;
  onChangeArea?: (() => void) | null;
  // The Share arrow's "Share from the desktop app" (docs/95 D11): opens the
  // desktop link and stays in the call. Null where the desktop handoff is
  // not offered; the arrow then has nothing more to offer and is not drawn.
  onShareDesktop: (() => void) | null;
  // R99 (docs/102 D2): the Share arrow's "Share from OBS", with its line
  // (the key's code, or that there is none). Null where OBS is not offered.
  onShareObs?: (() => void) | null;
  obsNote?: string;
  // Armed for OBS and not live: the button is OBS's status.
  obs?: BarObs | null;
  // Leave (docs/95 OD11): the room view's own leave, which takes a shared
  // screen out of the room first.
  onLeave: () => void;
  // The room's chrome is hidden (docs/95 OD7): the bar fades with it.
  hidden?: boolean;
  popover: BarPopover | null;
  onPopover: (popover: BarPopover | null) => void;
  // Something is open from the bar or drawn above it (a popover, the share
  // menu, a toast, a note): the room keeps its chrome up meanwhile.
  onBusyChange?: (busy: boolean) => void;
  // The window's width, or 0 where it is unknown: a phone's bar holds
  // Switch camera only where it fits beside the rest.
  windowWidthPx?: number;
  // The measured box of the stack above the bar (a toast, a note), or null
  // while there is none: your own circle steps above it where the two would
  // meet (a phone, a narrow stage).
  onAboveBox?: (box: { width: number; height: number } | null) => void;
  // A screen shared from this room: 'busy' while the picker is open or the
  // share is connecting or ending, 'on' while live. The button becomes Stop
  // sharing; null is not sharing.
  sharing?: 'busy' | 'on' | null;
  onStopSharing?: () => void;
  // R97 (docs/100 D22): the screen is shared from elsewhere — the desktop
  // app, as this person. The button still reads Stop sharing; this is its
  // tooltip and accessible name. The Share arrow stays, so Share from this
  // browser can take the screen over (D21).
  sharingFrom?: string;
  // R97 (docs/100 D16, canvas board 9): how many wait to be let in. On a
  // phone the bar then holds People with the count, which opens the panel.
  waiting?: number;
  onOpenPeople?: () => void;
  // A side panel holds the right-hand column.
  panel: boolean;
  // CM6 (OD23, canvas P3): a phone. The bar sits on the band above the
  // footer. It has no room for the microphone's caret or the Share arrow:
  // the Microphone popover opens from the room's ⋮ there, and Switch camera
  // comes out of the Camera popover into the bar where the window is wide
  // enough for a seventh control. `raised`: the bottom sheet is open.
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
  onSharePart = null,
  onChangeArea = null,
  onShareDesktop,
  onShareObs = null,
  obsNote,
  obs = null,
  onLeave,
  hidden = false,
  popover,
  onPopover,
  onBusyChange,
  windowWidthPx = 0,
  onAboveBox,
  sharing = null,
  onStopSharing,
  sharingFrom,
  waiting = 0,
  onOpenPeople,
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
  const setPopover = onPopover;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const micCaretRef = useRef<HTMLButtonElement | null>(null);
  const cameraCaretRef = useRef<HTMLButtonElement | null>(null);
  const shareCaretRef = useRef<HTMLButtonElement | null>(null);
  const obsButtonRef = useRef<HTMLButtonElement | null>(null);
  // Where the Share arrow's menu opens: the arrow's top right, measured in
  // its click.
  const [shareAt, setShareAt] = useState<{ x: number; y: number } | null>(null);
  // The Share arrow: while not sharing, only where there is another way to
  // offer; while an area is shared, to change it; never on a phone's bar.
  const shareItems: MenuItem[] = [];
  if (onShareScreen) {
    shareItems.push({ label: SHARE_FROM_BROWSER_LABEL, onSelect: onShareScreen });
    if (onSharePart) shareItems.push({ label: PART_OF_SCREEN_LABEL, onSelect: onSharePart });
    if (onShareDesktop) shareItems.push({ label: SHARE_FROM_DESKTOP_LABEL, onSelect: onShareDesktop });
    if (onShareObs) shareItems.push({ label: SHARE_FROM_OBS_LABEL, note: obsNote, onSelect: onShareObs });
  }
  const changeArea = sharing === 'on' && sharingFrom === undefined ? onChangeArea : null;
  if (changeArea) shareItems.splice(0, shareItems.length, { label: CHANGE_AREA_LABEL, onSelect: changeArea });
  const shareSplit = changeArea !== null ? !narrow : (sharing === null || sharingFrom !== undefined) && obs === null && shareItems.length >= 2 && !narrow;
  // A popover left open never outlives what it belongs to.
  const shown =
    popover === 'mic' && !canTalk
      ? null
      : popover === 'camera' && !camera.canSend
        ? null
        : popover === 'share' && (!shareSplit || shareAt === null)
          ? null
          : popover === 'obs' && (obs === null || sharing !== null)
            ? null
            : popover;

  // A press anywhere outside closes it; Escape closes back onto its caret.
  // The share menu is a ContextMenu, which does both itself.
  useEffect(() => {
    if (shown === null || shown === 'share') return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setPopover(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); // handled: a panel under it stays (useEscape)
      (shown === 'mic' ? micCaretRef : shown === 'obs' ? obsButtonRef : cameraCaretRef).current?.focus();
      setPopover(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [shown, setPopover]);

  const on = cameraIsOn(camera);
  const failure = cameraFailureText(camera);
  // Why the last Unmute left this browser listening, in the microphone's
  // own failure words (voiceCopy's failureText).
  const micFailure = live && s.listenOnly && s.micFailure ? failureText({ error: s.micFailure }) : null;
  const cb = [styles.cb, styles.sq].join(' ');

  const busy = shown !== null || !!above || failure !== null || micFailure !== null;
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  // Gone with the bar: nothing of it holds the chrome any more, and
  // nothing of it is open when it comes back.
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  useEffect(() => () => setPopover(null), [setPopover]);

  // The stack above the bar, measured: it grows with what it says.
  const aboveRef = useRef<HTMLDivElement | null>(null);
  const hasAbove = !!above || failure !== null || micFailure !== null;
  useLayoutEffect(() => {
    if (!onAboveBox) return;
    const el = aboveRef.current;
    if (!hasAbove || !el) {
      onAboveBox(null);
      return;
    }
    const report = () => {
      const r = el.getBoundingClientRect();
      onAboveBox({ width: r.width, height: r.height });
    };
    report();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasAbove, onAboveBox]);
  useEffect(() => () => onAboveBox?.(null), [onAboveBox]);

  // A phone's bar: Switch camera is the one control past what every phone
  // holds, so it is drawn only where the window has the width.
  const switchFits = phoneBarFits(PHONE_BAR_MAX_CONTROLS + 1, windowWidthPx);
  const shareButton = onShareScreen && (
    <button type="button" className={[styles.cb, styles.share].join(' ')} data-testid="share-button" onClick={onShareScreen}>
      <ScreenIcon /> <span className={styles.cbLabel}>{SHARE_SCREEN_LABEL}</span>
    </button>
  );

  const stopButton = (
    <button
      type="button"
      className={[styles.cb, styles.share].join(' ')}
      data-on={sharing === 'on' ? 'true' : 'false'}
      disabled={sharing === 'busy'}
      data-testid="share-button"
      title={sharingFrom}
      aria-label={sharingFrom}
      onClick={onStopSharing}
    >
      <ScreenIcon />{' '}
      <span className={styles.cbLabel}>{sharing === 'on' ? STOP_SHARING_LABEL : SHARING_STARTING_LABEL}</span>
    </button>
  );

  // R99: armed for OBS, not live. The button is the status; the popover
  // says what to do and offers the OBS page and Cancel.
  const obsButton = obs && (
    <span className={styles.split} data-open={shown === 'obs' ? 'true' : 'false'}>
      <button
        ref={obsButtonRef}
        type="button"
        className={[styles.cb, styles.share].join(' ')}
        data-testid="share-button"
        data-obs={obs.problem ? 'problem' : 'waiting'}
        aria-haspopup="dialog"
        aria-expanded={shown === 'obs'}
        onClick={() => setPopover(shown === 'obs' ? null : 'obs')}
      >
        <span className={obs.problem ? styles.obsDotProblem : styles.obsDot} aria-hidden="true" />{' '}
        <span className={styles.cbLabel}>{obs.problem ? OBS_PROBLEM_LABEL : OBS_WAITING_LABEL}</span>
      </button>
    </span>
  );

  return (
    <div
      className={[styles.barBand, hidden ? styles.barHidden : ''].filter(Boolean).join(' ')}
      data-testid="call-bar-band"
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
        {hasAbove && (
          <div ref={aboveRef} className={styles.barAbove} data-testid="call-bar-above">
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
          <MicPopover actions={actions} onOpenPanel={() => setPopover(null)} call className={styles.micPopover} />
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
        {shown === 'obs' && obs && (
          <div
            className={[voiceStyles.popover, styles.cameraPopover].join(' ')}
            role="dialog"
            aria-label={obs.title}
            data-testid="obs-popover"
          >
            <strong className={voiceStyles.popoverTitle}>{obs.title}</strong>
            <p className={styles.obsBody}>{obs.body}</p>
            <span className={styles.obsActions}>
              <a href={obs.pageHref} target="_blank" rel="noopener" className={styles.obsPage}>
                {OBS_PAGE_LABEL} ↗
              </a>
              <button
                type="button"
                className={voiceStyles.linkBtn}
                onClick={() => {
                  setPopover(null);
                  obs.onCancel();
                }}
              >
                {OBS_CANCEL_LABEL}
              </button>
            </span>
          </div>
        )}
        {/* Front ⇄ back. The controller swaps the track inside the one
            publisher session, so the broadcast and the roster entry stay. */}
        {narrow && switchFits && camera.canSend && on && camera.canSwitchFacing && (
          <IconButton label={SWITCH_CAMERA_LABEL} className={cb} data-testid="switch-camera" onClick={camera.switchFacing}>
            <SwitchCameraIcon />
          </IconButton>
        )}
        {sharing === null && obsButton ? (
          obsButton
        ) : sharing !== null && !shareSplit ? (
          stopButton
        ) : shareSplit ? (
          <span className={styles.split} data-open={shown === 'share' ? 'true' : 'false'}>
            {sharing !== null ? stopButton : shareButton}
            <IconButton
              ref={shareCaretRef}
              label={MORE_SHARE_LABEL}
              className={styles.caret}
              aria-haspopup="menu"
              aria-expanded={shown === 'share'}
              onClick={(e) => {
                if (shown === 'share') {
                  setPopover(null);
                  return;
                }
                const r = e.currentTarget.getBoundingClientRect();
                setShareAt({ x: r.right, y: r.top - 6 });
                setPopover('share');
              }}
            >
              <span aria-hidden="true">▴</span>
            </IconButton>
          </span>
        ) : (
          shareButton
        )}
        {/* A phone's way to who waits: the header's People is up there,
            the bar is where the thumb is. Only while someone waits. */}
        {narrow && waiting > 0 && onOpenPeople && (
          <span className={askStyles.badged}>
            <IconButton label={peopleWaitingLabel('People', waiting)} className={cb} data-testid="bar-people" onClick={onOpenPeople}>
              <PeopleIcon />
            </IconButton>
            <span className={askStyles.badge} aria-hidden="true">
              {waiting}
            </span>
          </span>
        )}
        {live && <DeafenToggle actions={actions} s={s} className={cb} />}
        {/* The way out, last and apart (docs/95 OD11). A phone's bar has no
            width for the rule: the exit's colour sets it apart there. */}
        {!narrow && <span className={styles.barSep} aria-hidden="true" />}
        <IconButton label={LEAVE_LABEL} tone="danger" className={[cb, styles.leave].join(' ')} data-testid="leave-button" onClick={onLeave}>
          <LeaveIcon />
        </IconButton>
      </div>
      {/* Outside the bar's own box: the bar is transformed, and the menu is
          placed in the window's coordinates. */}
      {shown === 'share' && shareAt && (
        <ContextMenu
          items={shareItems}
          x={shareAt.x}
          y={shareAt.y}
          anchor="bottom-right"
          anchorRef={shareCaretRef}
          onClose={() => setPopover(null)}
        />
      )}
    </div>
  );
}
