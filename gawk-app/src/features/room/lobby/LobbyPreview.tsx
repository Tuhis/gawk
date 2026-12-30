// The preview of a call's lobby and start card (R98, docs/101 §5.1; revises
// docs/95 CL9, which drew the person's initial and no toggles): the camera's
// picture once it is on, else the initial; a microphone and a camera toggle
// on it, each with a caret that picks the device; and the microphone's level
// while it is on. The browser is asked only from a tap on a toggle; what was
// on when the last call was left comes back by itself only where the
// browser already allows it (lobbyDevices.ts, D2).
//
// useLobbyDevices holds the controller for the page; LobbyPreview draws it.
// The page calls `handOff` at Join, which lets go of both devices and says
// what was on (D3).

import { useEffect, useRef, useState } from 'react';
import styles from './lobby.module.css';
import voiceStyles from '../voice/voice.module.css';
import stageStyles from '../stage/stage.module.css';
import { IconButton } from '../../../ui/IconButton';
import { CameraIcon, CameraOffIcon, MicIcon, MicOffIcon } from '../../../ui/Icons';
import { initialOf } from '../stage/stagePeople';
import { loadMirror } from '../camera/cameraPrefs';
import {
  CAMERA_LABEL,
  CAMERA_SETTINGS_LABEL,
  SELF_VIEW_LABEL,
  cameraDeviceLabel,
  cameraFailureText,
  cameraToggleLabel,
} from '../camera/cameraCopy';
import type { LobbyDeviceError, LobbyKind } from './lobbyDevices';
import type { LobbyDevicesHandle } from './useLobbyDevices';
import {
  MIC_LABEL,
  MIC_LEVEL_LABEL,
  MIC_SETTINGS_LABEL,
  micDeviceLabel,
  micFailureText,
  micToggleLabel,
} from './lobbyCopy';

// The microphone's level, 0..1, from an AnalyserNode on its stream. Where
// there is no Web Audio (tests), it stays at zero.
function useMicLevel(stream: MediaStream | null): number {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    if (stream === null) return;
    const Ctor = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
    if (typeof Ctor !== 'function') return;
    let ctx: AudioContext;
    try {
      ctx = new Ctor();
    } catch {
      return;
    }
    // A microphone that opened by itself on arrival (D2) gets a context
    // before any tap, which Chrome creates suspended: a suspended graph
    // reads silence. Resume now, and once more on the first tap or key.
    const resume = () => void ctx.resume().catch(() => {});
    resume();
    const onGesture = () => {
      off();
      if (ctx.state === 'suspended') resume();
    };
    const off = () => {
      document.removeEventListener('pointerdown', onGesture, true);
      document.removeEventListener('keydown', onGesture, true);
    };
    document.addEventListener('pointerdown', onGesture, true);
    document.addEventListener('keydown', onGesture, true);
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    let raf = 0;
    let shown = 0;
    const tick = () => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      // dBFS from -60 to -10 across the meter; quick up, slow down.
      const db = 20 * Math.log10(Math.max(rms, 1e-6));
      const target = Math.min(1, Math.max(0, (db + 60) / 50));
      shown = target > shown ? target : shown * 0.85 + target * 0.15;
      setLevel(Math.round(shown * 20) / 20);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      off();
      cancelAnimationFrame(raf);
      source.disconnect();
      void ctx.close().catch(() => {});
    };
  }, [stream]);
  return stream === null ? 0 : level;
}

function failureLine(kind: LobbyKind, error: LobbyDeviceError | null): string | null {
  if (error === null) return null;
  if (kind === 'mic') return micFailureText(error);
  return cameraFailureText({ state: 'failed', reason: error === 'failed' ? 'capture' : error });
}

function DevicePopover({
  kind,
  handle,
  onPick,
}: {
  kind: LobbyKind;
  handle: LobbyDevicesHandle;
  onPick: () => void;
}) {
  const s = handle.state[kind];
  const label = kind === 'mic' ? MIC_LABEL : CAMERA_LABEL;
  return (
    <div
      className={[voiceStyles.popover, styles.devicePopover].join(' ')}
      role="dialog"
      aria-label={label}
      data-testid={`lobby-${kind}-popover`}
    >
      <strong className={voiceStyles.popoverTitle}>{label}</strong>
      <div className={stageStyles.deviceList} role="radiogroup" aria-label={label}>
        {s.devices.map((d, i) => (
          <button
            key={d.deviceId}
            type="button"
            role="radio"
            aria-checked={s.deviceId === d.deviceId}
            className={stageStyles.device}
            onClick={() => {
              handle.select(kind, d.deviceId);
              onPick();
            }}
          >
            {kind === 'mic' ? micDeviceLabel(d.label, i) : cameraDeviceLabel(d.label, i)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function LobbyPreview({ name, handle }: { name: string; handle: LobbyDevicesHandle }) {
  const { offer, state } = handle;
  const [open, setOpen] = useState<LobbyKind | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [mirror] = useState(loadMirror);
  const camStream = state.camera.on ? state.camera.stream : null;
  const level = useMicLevel(state.mic.on ? state.mic.stream : null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = camStream;
    return () => {
      video.srcObject = null;
    };
  }, [camStream]);

  // A click outside the popover, or Escape, closes it.
  useEffect(() => {
    if (open === null) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(null);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const any = offer.mic || offer.camera;
  const lines = (['mic', 'camera'] as const).map((k) => (offer[k] ? failureLine(k, state[k].error) : null)).filter(Boolean);

  const toggle = (kind: LobbyKind) => {
    const s = state[kind];
    const on = s.on || s.opening;
    const label = kind === 'mic' ? micToggleLabel(on) : cameraToggleLabel(on);
    const settings = kind === 'mic' ? MIC_SETTINGS_LABEL : CAMERA_SETTINGS_LABEL;
    const icon = kind === 'mic' ? on ? <MicIcon /> : <MicOffIcon /> : on ? <CameraIcon /> : <CameraOffIcon />;
    return (
      <span className={styles.toggleSplit} data-open={open === kind ? 'true' : 'false'}>
        <IconButton
          label={label}
          aria-pressed={on}
          className={styles.toggle}
          data-on={on ? 'true' : 'false'}
          data-testid={`lobby-${kind}-toggle`}
          onClick={() => handle.set(kind, !on)}
        >
          {icon}
        </IconButton>
        {/* The list has labels only once the device was allowed; before that
            there is nothing to pick from. */}
        {s.devices.length > 1 && (
          <IconButton
            label={settings}
            className={styles.toggleCaret}
            aria-haspopup="dialog"
            aria-expanded={open === kind}
            onClick={() => setOpen(open === kind ? null : kind)}
          >
            <span aria-hidden="true">▴</span>
          </IconButton>
        )}
        {open === kind && <DevicePopover kind={kind} handle={handle} onPick={() => setOpen(null)} />}
      </span>
    );
  };

  return (
    <div className={styles.previewCol}>
      <div className={styles.previewWrap} ref={rootRef}>
        <div className={styles.preview} data-camera={camStream ? 'on' : 'off'}>
          {camStream ? (
            <video
              ref={videoRef}
              className={styles.previewVideo}
              style={{ transform: mirror ? 'scaleX(-1)' : undefined }}
              autoPlay
              muted
              playsInline
              aria-label={SELF_VIEW_LABEL}
              data-testid="lobby-self-view"
            />
          ) : (
            <span className={styles.previewInitial} aria-hidden="true">
              {initialOf(name)}
            </span>
          )}
          <span className={styles.previewName}>{name}</span>
          {offer.mic && state.mic.on && (
            <span
              className={styles.micLevel}
              role="meter"
              aria-label={MIC_LEVEL_LABEL}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(level * 100)}
              data-testid="lobby-mic-level"
            >
              {[0, 1, 2, 3, 4].map((i) => (
                <span key={i} data-lit={level > i / 5 ? 'true' : 'false'} />
              ))}
            </span>
          )}
        </div>
        {any && (
          <div className={styles.toggles} role="group" aria-label="Microphone and camera">
            {offer.mic && toggle('mic')}
            {offer.camera && toggle('camera')}
          </div>
        )}
      </div>
      {lines.map((line) => (
        <p key={line} className={styles.deviceNote} role="status">
          {line}
        </p>
      ))}
    </div>
  );
}
