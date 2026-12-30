// The page's hold on its lobby devices (R98, docs/101): the controller
// (lobbyDevices.ts) for the life of a lobby or start card, and the hand-off
// at Join. LobbyPreview.tsx draws it.

import { useEffect, useRef, useState } from 'react';
import { openMicrophone } from '../../../lib/audioSession';
import { cameraSendSupported } from '../camera/cameraSupport';
import { loadCameraDeviceId, loadCameraOn, saveCameraDeviceId, saveCameraOn } from '../camera/cameraPrefs';
import { voiceCaptureSupported } from '../voice/voiceCapture';
import { loadCallMic, loadMicDeviceId, loadNoiseMode, saveCallMic, saveMicDeviceId } from '../voice/voicePrefs';
import { LobbyDevices, devicePermissionGranted, initialLobbyState, type LobbyDevicesState, type LobbyKind } from './lobbyDevices';
import { clearLobbyIntent, setLobbyIntent } from './lobbyIntent';

export interface LobbyDevicesHandle {
  // Which toggles are drawn: what this browser can open, in this call.
  offer: Record<LobbyKind, boolean>;
  state: LobbyDevicesState;
  set: (kind: LobbyKind, on: boolean) => void;
  select: (kind: LobbyKind, deviceId: string) => void;
  // Join: let go of both and say what was on.
  handOff: () => Record<LobbyKind, boolean>;
}

function realDeps() {
  return {
    getUserMedia: (c: MediaStreamConstraints) =>
      c.audio ? openMicrophone(c) : navigator.mediaDevices.getUserMedia(c),
    enumerateDevices: () => navigator.mediaDevices.enumerateDevices(),
    permissionGranted: devicePermissionGranted,
    noiseMode: loadNoiseMode,
    saveDeviceId: (kind: LobbyKind, id: string | null) => (kind === 'mic' ? saveMicDeviceId(id) : saveCameraDeviceId(id)),
  };
}

// `voice`: the call has voice, so a microphone is worth offering.
export function useLobbyDevices({ voice }: { voice: boolean }): LobbyDevicesHandle {
  const [offer] = useState(() => ({ mic: voice && voiceCaptureSupported(), camera: cameraSendSupported() }));
  const [init] = useState(() => ({ micDeviceId: loadMicDeviceId(), cameraDeviceId: loadCameraDeviceId() }));
  const [state, setState] = useState<LobbyDevicesState>(() => initialLobbyState(init));
  const ctrlRef = useRef<LobbyDevices | null>(null);

  // Built in the effect, so StrictMode's second mount gets a live one.
  useEffect(() => {
    // A lobby shown again (a knock declined, cancelled) says afresh.
    clearLobbyIntent();
    const ctrl = new LobbyDevices(realDeps(), setState, init);
    ctrlRef.current = ctrl;
    // What was on when the last call was left, where no prompt can appear.
    void ctrl.restore({
      mic: offer.mic && loadCallMic() === 'on',
      camera: offer.camera && loadCameraOn(),
    });
    return () => {
      ctrl.dispose();
      if (ctrlRef.current === ctrl) ctrlRef.current = null;
    };
  }, [init, offer]);

  return {
    offer,
    state,
    set: (kind, on) => {
      if (offer[kind]) void ctrlRef.current?.set(kind, on);
    },
    select: (kind, deviceId) => {
      if (offer[kind]) void ctrlRef.current?.select(kind, deviceId);
    },
    handOff: () => {
      const on = ctrlRef.current?.handOff() ?? { mic: false, camera: false };
      return { mic: offer.mic && on.mic, camera: offer.camera && on.camera };
    },
  };
}

// Join, Start call or Ask to join: let go of the devices, remember them as
// the call's last state, and leave the call its word (docs/101 D3).
// `code`: the lobby's room, or null on the start card (the call it mints).
export function handOffLobbyDevices(devices: LobbyDevicesHandle, code: string | null): void {
  const on = devices.handOff();
  if (devices.offer.mic) saveCallMic(on.mic ? 'on' : 'off');
  if (devices.offer.camera) saveCameraOn(on.camera);
  setLobbyIntent({ mic: on.mic, camera: on.camera }, code);
}

