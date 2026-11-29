// The join card of a room with cameras (R89, docs/93 D19, OD15, canvas "Join
// voice with camera"): a camera preview with microphone and camera toggles,
// above the talk-mode choice, and the sentence that says who sees the camera.
// The voice panel shows it in place of its plain join row while this browser
// is not in voice.
//
// The preview is the local camera and nothing else: no ticket is asked for
// and nothing is published until the join, and then only after the voice
// session has connected (the room view arms that).

import { useEffect, useRef, useState } from 'react';
import styles from './stage.module.css';
import voiceStyles from '../voice/voice.module.css';
import { Button } from '../../../ui/Button';
import { IconButton } from '../../../ui/IconButton';
import { CameraIcon, CameraOffIcon, HeadphonesIcon, MicIcon, MicOffIcon } from '../../../ui/Icons';
import { CameraCaptureError, openCamera, type CameraCaptureLike } from '../../../media/camera';
import { useRoomStore } from '../../../state/roomStore';
import { CAMERA_NOTICE, SELF_VIEW_LABEL, cameraFailureText, cameraToggleLabel } from '../camera/cameraCopy';
import type { CameraFailure } from '../camera/cameraController';
import { loadCameraOn, saveCameraOn } from '../camera/cameraPrefs';
import { useRoomCamera } from '../camera/RoomCamera';
import type { VoiceActions } from '../voice/useRoomVoice';
import { voiceCaptureSupported } from '../voice/voiceCapture';
import { FIRST_JOIN_TITLE, JOIN_VOICE_LABEL, VOICE_NOTICE } from '../voice/voiceCopy';
import { loadTalkModeChosen, saveTalkModeChosen } from '../voice/voicePrefs';
import { PttKeyPicker, TalkModeSwitch } from '../voice/VoicePanel';
import { useVoiceStore } from '../voice/voiceStore';
import { cameraIsOn } from './cameraButton';
import { initialOf } from './stagePeople';

function previewFailure(e: unknown): CameraFailure {
  if (!(e instanceof CameraCaptureError)) return 'capture';
  switch (e.kind) {
    case 'denied':
    case 'no-device':
    case 'in-use':
      return e.kind;
    case 'unsupported':
      return 'no-capture';
    default:
      return 'capture';
  }
}

// The preview's own camera, open exactly while `active`. Opening follows the
// card appearing with the toggle on, or the toggle's click; closing follows
// the toggle, the join, or the card going away.
function useCameraPreview(active: boolean, deviceId: string | null): { stream: MediaStream | null; failure: CameraFailure | null } {
  const [view, setView] = useState<{ stream: MediaStream | null; failure: CameraFailure | null }>({ stream: null, failure: null });
  useEffect(() => {
    if (!active) return;
    let capture: CameraCaptureLike | null = null;
    let gone = false;
    openCamera({ deviceId, facing: 'user' }).then(
      (c) => {
        // Closed while the browser was still asking: release it at once.
        if (gone) {
          c.stop();
          return;
        }
        capture = c;
        setView({ stream: c.stream, failure: null });
      },
      (e: unknown) => {
        if (!gone) setView({ stream: null, failure: previewFailure(e) });
      },
    );
    return () => {
      gone = true;
      capture?.stop();
      setView({ stream: null, failure: null });
    };
  }, [active, deviceId]);
  return view;
}

function PreviewVideo({ stream, mirror }: { stream: MediaStream; mirror: boolean }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    return () => {
      el.srcObject = null;
    };
  }, [stream]);
  return (
    <video
      ref={ref}
      className={styles.previewVideo}
      style={{ transform: mirror ? 'scaleX(-1)' : undefined }}
      autoPlay
      muted
      playsInline
      aria-label={SELF_VIEW_LABEL}
      data-testid="join-preview"
    />
  );
}

interface Props {
  actions: VoiceActions;
  // The join is on its way: start the camera once voice connects.
  onCameraAfterJoin: () => void;
  // The talk mode was chosen on this card; the panel need not ask again.
  onTalkModeChosen: () => void;
}

export function JoinCard({ actions, onCameraAfterJoin, onTalkModeChosen }: Props) {
  const s = useVoiceStore();
  const camera = useRoomCamera();
  const available = useRoomStore((st) => st.voiceAvailable);
  const name = useRoomStore((st) => st.snapshot?.participants.find((p) => p.id === st.snapshot?.yourId)?.nickname ?? '');
  const [canSpeak] = useState(voiceCaptureSupported);
  const [chosen] = useState(loadTalkModeChosen);
  const live = cameraIsOn(camera);
  // OD15: off the first time, then as it was at the last join on this device.
  // A camera already on (it needs no voice, D9) is simply shown.
  const [wanted, setWanted] = useState(() => camera.canSend && loadCameraOn());
  const cameraOn = camera.canSend && (live || wanted);
  const preview = useCameraPreview(cameraOn && !live, camera.deviceId);
  const stream = live ? camera.localStream : preview.stream;
  const failure = live ? null : preview.failure;

  const toggleCamera = () => {
    if (live) {
      camera.turnOff();
      setWanted(false);
    } else {
      setWanted(!wanted);
    }
  };

  const join = (listenOnly: boolean) => {
    saveCameraOn(cameraOn);
    if (!listenOnly && !chosen) {
      saveTalkModeChosen();
      onTalkModeChosen();
    }
    if (cameraOn && !live) onCameraAfterJoin();
    actions.join(listenOnly);
  };

  return (
    <div className={styles.joinCard} role="group" aria-label={JOIN_VOICE_LABEL} data-testid="join-card">
      <div className={styles.preview}>
        {stream ? (
          <PreviewVideo stream={stream} mirror={camera.mirror} />
        ) : (
          <span className={styles.previewInitial} aria-hidden="true">
            {initialOf(name)}
          </span>
        )}
        {name !== '' && <span className={styles.previewName}>{name}</span>}
        <div className={styles.previewToggles}>
          {canSpeak && (
            <IconButton
              label={s.selfMuted ? 'Unmute microphone' : 'Mute microphone'}
              aria-pressed={s.selfMuted}
              className={styles.round}
              data-off={s.selfMuted ? 'true' : 'false'}
              onClick={() => actions.setMuted(!s.selfMuted)}
            >
              {s.selfMuted ? <MicOffIcon /> : <MicIcon />}
            </IconButton>
          )}
          {camera.canSend && (
            <IconButton
              label={cameraToggleLabel(cameraOn)}
              aria-pressed={cameraOn}
              className={styles.round}
              data-on={cameraOn ? 'true' : 'false'}
              onClick={toggleCamera}
            >
              {cameraOn ? <CameraIcon /> : <CameraOffIcon />}
            </IconButton>
          )}
        </div>
      </div>
      {failure && (
        <p className={voiceStyles.status} role="status" data-tone="warn">
          {cameraFailureText({ state: 'failed', reason: failure })}
        </p>
      )}
      {canSpeak && !chosen && (
        <div className={styles.joinTalk}>
          <strong className={voiceStyles.firstJoinTitle}>{FIRST_JOIN_TITLE}</strong>
          <TalkModeSwitch actions={actions} s={s} />
          {s.talkMode === 'ptt' && <PttKeyPicker actions={actions} pttKey={s.pttKey} />}
        </div>
      )}
      <div className={styles.joinNotices}>
        <span>{VOICE_NOTICE}</span>
        <span className={styles.cameraNotice}>{CAMERA_NOTICE}</span>
      </div>
      <div className={voiceStyles.joinRow}>
        {canSpeak && (
          <Button className={voiceStyles.joinBtn} onClick={() => join(false)} disabled={!available}>
            <MicIcon /> {JOIN_VOICE_LABEL}
          </Button>
        )}
        <Button variant="secondary" onClick={() => join(true)} disabled={!available}>
          <HeadphonesIcon /> {canSpeak ? 'Listen only' : 'Join listen-only'}
        </Button>
      </div>
    </div>
  );
}
