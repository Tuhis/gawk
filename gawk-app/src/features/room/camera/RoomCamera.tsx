// The React glue of room cameras (R89, docs/93): what the room view mounts
// (useRoomCameraHost + RoomCameraProvider) and what the layout reads
// (useRoomCamera). The media components are in FaceVideo.tsx.
//
// One CameraWatch per room view, and one CameraController once the room has
// cameras. They act only on explicit events — a click, a record from the room
// session, a change of the room store — never on a re-render (CODE-REVIEW's
// effect rule); the room session's commands are read through a ref.

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { listCameras, openCamera, type CameraDevice, type CameraFacing } from '../../../media/camera';
import { cameraOf, mayAttach, roomHasCameras, useRoomStore } from '../../../state/roomStore';
import { selectCertHashList, useTransportStore } from '../../../state/transportStore';
import { CameraPublisher } from '../../../transport/camera-publisher';
import { ROOM_COMMAND_CAMERA_WATCH } from '../../../transport/wire';
import { acceptCurrentTerms, hasAcceptedCurrentTerms } from '../../terms/acceptance';
import type { RoomCameraEvents, RoomCommands } from '../useRoomSession';
import { CameraController, type CameraFailure, type CameraRoomInfo, type CameraState } from './cameraController';
import { loadCameraDeviceId, saveCameraDeviceId, saveCameraOn, saveMirror } from './cameraPrefs';
import { useCameraStore } from './cameraStore';
import { cameraSendSupported } from './cameraSupport';
import { CameraWatch, type CameraWatchLike } from './cameraWatch';
import { reportingCameraPublishers } from './cameraTelemetry';
import { facePipelineFactory } from './facePipeline';
import { takeLobbyCamera } from '../lobby/lobbyIntent';
import type { FacePipelineFactory } from './facePlayer';

export interface CameraActions {
  turnOn: () => void;
  turnOff: () => void;
  // Picks a camera by deviceId; with the camera on, it is swapped in place.
  selectDevice: (deviceId: string) => void;
  // Front ⇄ back on a phone.
  switchFacing: () => void;
  setMirror: (mirror: boolean) => void;
}

// What the room view hands the provider. Stable for the life of the view.
export interface RoomCameraHost {
  actions: CameraActions;
  watch: CameraWatchLike;
  createFacePipeline: FacePipelineFactory;
}

// The room session, as the camera code needs it (see CameraRoomInfo).
export function cameraRoomInfo(): CameraRoomInfo {
  const { status, snapshot, connection, states, cameraRoster } = useRoomStore.getState();
  return {
    status:
      status === 'joined' && snapshot !== null
        ? 'joined'
        : status === 'connecting' || status === 'reconnecting'
          ? 'waiting'
          : 'gone',
    capable: roomHasCameras(snapshot),
    connection,
    yourId: snapshot?.yourId ?? 0,
    caps: snapshot?.caps ?? 0,
    states,
    ownCameraId: snapshot ? (cameraOf(cameraRoster, snapshot.yourId)?.broadcastId ?? null) : null,
  };
}

function relay(): { serverUrl: string; connectOpts: { certHashHex: string } } {
  const t = useTransportStore.getState();
  // The same pins every relay session dials with.
  return { serverUrl: t.serverUrl, connectOpts: { certHashHex: selectCertHashList(t) } };
}

// The terms prompt a camera start is waiting on (docs/93 D26). The room view
// renders TermsPromptModal while `open`.
export interface CameraTermsPrompt {
  open: boolean;
  accept: () => void;
  cancel: () => void;
}

// Mounted once by the room view, beside useRoomVoice: `events` goes to
// useRoomSession, `host` to RoomCameraProvider, `terms` to the room view's
// TermsPromptModal.
export function useRoomCameraHost({ commandsRef }: { commandsRef: RefObject<RoomCommands | null> }): {
  host: RoomCameraHost;
  events: RoomCameraEvents;
  terms: CameraTermsPrompt;
} {
  const ctrlRef = useRef<CameraController | null>(null);
  const [termsOpen, setTermsOpen] = useState(false);
  // host.actions.turnOn, for the lobby's camera (below): the terms come first
  // there as on a click.
  const turnOnRef = useRef<() => void>(() => {});
  // Built with the view, not in the effect: a face mounts (and asks for a
  // ticket) before its parent's effects run.
  const [watch] = useState(
    () =>
      new CameraWatch({
        sendWatch: () => commandsRef.current?.cameraWatch() ?? false,
        room: cameraRoomInfo,
        now: () => performance.now(),
      }),
  );

  useEffect(() => {
    useCameraStore.getState().reset();
    // The controller, the device list and the devicechange listener exist
    // only in a room with cameras: a cameraless room never touches the
    // cameras. Built the first time the room has the capability (it can
    // appear mid-session, D25) and kept for the view's life: it closes the
    // camera itself when the capability goes.
    let ctrl: CameraController | null = null;
    const devices = typeof navigator !== 'undefined' ? () => navigator.mediaDevices : () => undefined;
    const onDevices = () => ctrl?.refreshDevices();
    const ensureController = () => {
      if (ctrl !== null || !cameraRoomInfo().capable) return;
      ctrl = new CameraController(
        {
          sendStart: () => commandsRef.current?.cameraStart() ?? false,
          sendAttach: (id, token, nonce) => commandsRef.current?.cameraAttach(id, token, nonce) ?? false,
          sendStop: () => commandsRef.current?.cameraStop() ?? false,
          room: cameraRoomInfo,
          openCamera,
          listCameras,
          // R93 (docs/97 D6): each publisher session reports behind the
          // room view's gate.
          createPublisher: reportingCameraPublishers((ticketHex, cb) => new CameraPublisher({ ...relay(), ticketHex }, cb)),
          onChange: (st) => useCameraStore.getState().set(st),
          forgetDevice: () => saveCameraDeviceId(null),
        },
        // The remembered camera, else the one facing the user.
        { deviceId: loadCameraDeviceId(), facing: 'user' },
      );
      ctrlRef.current = ctrl;
      // A camera plugged in or pulled out.
      devices()?.addEventListener?.('devicechange', onDevices);
    };
    // R98 (docs/101 D3): a camera that was on in the lobby is turned on
    // once, decided by the first joined state: where the room has cameras
    // and lets this participant send one. Through the same turnOn as the
    // call bar's, so the first camera still waits for the terms.
    const startFromLobby = () => {
      const { status, snapshot } = useRoomStore.getState();
      if (status !== 'joined' || snapshot === null) return;
      if (takeLobbyCamera(snapshot.code) !== true) return;
      if (ctrl === null || !roomHasCameras(snapshot) || !mayAttach(snapshot) || !cameraSendSupported()) return;
      turnOnRef.current();
    };
    ensureController();
    startFromLobby();
    const offRoom = useRoomStore.subscribe(() => {
      ensureController();
      ctrl?.onRoomChange();
      watch.onRoomChange();
      startFromLobby();
    });
    return () => {
      offRoom();
      if (ctrl !== null) {
        devices()?.removeEventListener?.('devicechange', onDevices);
        if (ctrlRef.current === ctrl) ctrlRef.current = null;
        ctrl.dispose();
      }
      watch.close();
      useCameraStore.getState().reset();
    };
    // Mount only: the refs carry everything that changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const host = useMemo<RoomCameraHost>(
    () => ({
      actions: {
        turnOn: () => {
          // A camera is a broadcast, screened like a stream: the first one
          // waits for the current terms, as a stream's start does (docs/93
          // D26). Nothing is opened or asked for before they are accepted.
          if (!hasAcceptedCurrentTerms()) {
            setTermsOpen(true);
            return;
          }
          saveCameraOn(true);
          void ctrlRef.current?.turnOn();
        },
        turnOff: () => {
          saveCameraOn(false);
          ctrlRef.current?.turnOff();
        },
        selectDevice: (deviceId) => {
          saveCameraDeviceId(deviceId);
          ctrlRef.current?.selectDevice(deviceId);
        },
        switchFacing: () => ctrlRef.current?.switchFacing(),
        setMirror: (mirror) => {
          saveMirror(mirror);
          useCameraStore.getState().set({ mirror });
        },
      },
      watch,
      createFacePipeline: facePipelineFactory(relay),
    }),
    [watch],
  );

  const events = useMemo<RoomCameraEvents>(
    () => ({
      onTicket: (nonce, ticket) => ctrlRef.current?.onTicket(nonce, ticket),
      onViewTicket: (ttl, ticket) => watch.onViewTicket(ttl, ticket),
      onRejected: (command, reason, message) => {
        if (command === ROOM_COMMAND_CAMERA_WATCH) watch.onRejected(reason);
        else ctrlRef.current?.onRejected(command, reason, message);
      },
    }),
    [watch],
  );

  turnOnRef.current = host.actions.turnOn;

  const terms = useMemo<CameraTermsPrompt>(
    () => ({
      open: termsOpen,
      accept: () => {
        acceptCurrentTerms();
        setTermsOpen(false);
        host.actions.turnOn();
      },
      cancel: () => setTermsOpen(false),
    }),
    [termsOpen, host],
  );

  return { host, events, terms };
}

interface CameraContextValue {
  host: RoomCameraHost;
  facesOff: boolean;
}

const RoomCameraContext = createContext<CameraContextValue | null>(null);

// Wraps the room view. `facesOff` is What to show → None (docs/93 D20):
// every face under it closes its session.
export function RoomCameraProvider({
  host,
  facesOff,
  children,
}: {
  host: RoomCameraHost;
  facesOff: boolean;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ host, facesOff }), [host, facesOff]);
  return <RoomCameraContext.Provider value={value}>{children}</RoomCameraContext.Provider>;
}

// Null outside a RoomCameraProvider: the face components then render nothing
// live, and useRoomCamera reports a room without cameras.
export function useRoomCameraContext(): CameraContextValue | null {
  return useContext(RoomCameraContext);
}

const NO_ACTIONS: CameraActions = {
  turnOn: () => {},
  turnOff: () => {},
  selectDevice: () => {},
  switchFacing: () => {},
  setMirror: () => {},
};

// Everything the layout needs to draw the Camera control and its popover.
// The join card's starting state for the camera toggle is not here: it is
// loadCameraOn() in cameraPrefs.ts (docs/93 OD15), read once when the card
// opens.
export interface RoomCamera extends CameraActions {
  // The room has cameras and this browser asked for them: show the camera UI
  // at all (docs/93 D3, D17, D25). Follows every RoomState.
  capable: boolean;
  // This participant may send one: the room's attach grant (docs/93 D24) and
  // a browser that can capture and encode. False ⇒ no Camera button.
  canSend: boolean;
  state: CameraState;
  // Why it is 'failed' or 'ended'; cameraFailureText() has the line.
  reason: CameraFailure | null;
  devices: CameraDevice[];
  deviceId: string | null;
  // Which way the open camera faces, and whether there is another way.
  facing: CameraFacing | null;
  canSwitchFacing: boolean;
  // The self view is mirrored ("Mirror my view").
  mirror: boolean;
  // The local track's stream while the camera is open (SelfView draws it).
  localStream: MediaStream | null;
}

export function useRoomCamera(): RoomCamera {
  const ctx = useRoomCameraContext();
  const snapshot = useRoomStore((s) => s.snapshot);
  const cam = useCameraStore();
  const capable = ctx !== null && roomHasCameras(snapshot);
  return {
    ...(ctx?.host.actions ?? NO_ACTIONS),
    capable,
    canSend: capable && mayAttach(snapshot) && cameraSendSupported(),
    state: cam.state,
    reason: cam.reason,
    devices: cam.devices,
    deviceId: cam.deviceId,
    facing: cam.facing,
    canSwitchFacing: cam.facing !== null,
    mirror: cam.mirror,
    localStream: cam.localStream,
  };
}
