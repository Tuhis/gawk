// @vitest-environment jsdom
//
// The camera glue the room view mounts (R89 CM3): useRoomCameraHost wires the
// controller to the room session's commands and answers, and useRoomCamera is
// what the layout reads. The camera and the publisher are faked at their
// module seams.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { useRef } from 'react';

const { cams, pubs, FakePublisher } = vi.hoisted(() => {
  interface Cam {
    choice: unknown;
    stream: unknown;
    stopped: number;
  }
  const cams: Cam[] = [];
  class FakePublisher {
    opts: { serverUrl: string; ticketHex: string; connectOpts: unknown };
    cb: { onMinted: (id: string, token: string) => void; onGone: (g: unknown) => void };
    closes: boolean[] = [];
    constructor(opts: FakePublisher['opts'], cb: FakePublisher['cb']) {
      this.opts = opts;
      this.cb = cb;
      pubs.push(this);
    }
    async start() {}
    pushFrame() {}
    close(end: boolean) {
      this.closes.push(end);
    }
  }
  const pubs: FakePublisher[] = [];
  return { cams, pubs, FakePublisher };
});

vi.mock('../../../media/camera', async (importActual) => ({
  ...(await importActual<typeof import('../../../media/camera')>()),
  listCameras: async () => [{ deviceId: 'cam-a', label: 'Front camera' }],
  openCamera: async (choice: unknown) => {
    const cam = { choice, stream: { id: `s${cams.length}` }, stopped: 0 };
    cams.push(cam);
    return {
      stream: cam.stream,
      deviceId: 'cam-a',
      facing: null,
      startFrames: async () => {},
      onEnded: () => {},
      stop: () => {
        cam.stopped++;
      },
    };
  },
}));
vi.mock('../../../transport/camera-publisher', () => ({ CameraPublisher: FakePublisher }));
vi.mock('./cameraSupport', () => ({ roomCamerasSupported: () => true, cameraSendSupported: () => true }));

import { useRoomStore } from '../../../state/roomStore';
import { useTransportStore } from '../../../state/transportStore';
import {
  ROOM_CAP_CAMERA,
  ROOM_COMMAND_CAMERA_START,
  ROOM_COMMAND_CAMERA_WATCH,
  ROOM_REJECT_LIMIT,
  ROOM_REJECT_UNAVAILABLE,
  ROOM_STATE_FLAG_ATTACH_OK,
  type RoomState,
} from '../../../transport/wire';
import type { RoomCameraEvents, RoomCommands } from '../useRoomSession';
import { acceptCurrentTerms } from '../../terms/acceptance';
import { clearLobbyIntent, setLobbyIntent, takeLobbyCamera } from '../lobby/lobbyIntent';
import { cameraFailureText } from './cameraCopy';
import { loadCameraDeviceId, loadCameraOn, loadMirror } from './cameraPrefs';
import {
  RoomCameraProvider,
  useRoomCamera,
  useRoomCameraHost,
  type CameraTermsPrompt,
  type RoomCamera,
  type RoomCameraHost,
} from './RoomCamera';

function roomState(over: Partial<RoomState> = {}): RoomState {
  return {
    flags: ROOM_STATE_FLAG_ATTACH_OK,
    caps: ROOM_CAP_CAMERA,
    seq: 3,
    yourId: 7,
    code: 'AB2CD3',
    displayName: '',
    creatorToken: new Uint8Array(0),
    key: new Uint8Array([1, 2, 3, 4, 5, 6]),
    attachments: [],
    participants: [],
    ...over,
  };
}

let sent: unknown[][];
let camera: RoomCamera;
let events: RoomCameraEvents;
let host: RoomCameraHost;
let terms: CameraTermsPrompt;

function Reader() {
  camera = useRoomCamera();
  return <p data-testid="line">{cameraFailureText(camera)}</p>;
}

// What RoomView does: the host beside the room session, the provider around
// the view.
function View() {
  const commandsRef = useRef<RoomCommands | null>(null);
  commandsRef.current ??= {
    cameraStart: () => (sent.push(['start']), true),
    cameraAttach: (id: string, token: string, nonce: Uint8Array) => (sent.push(['attach', id, token, nonce]), true),
    cameraStop: () => (sent.push(['stop']), true),
    cameraWatch: () => (sent.push(['watch']), true),
  } as unknown as RoomCommands;
  const cam = useRoomCameraHost({ commandsRef });
  events = cam.events;
  host = cam.host;
  terms = cam.terms;
  return (
    <RoomCameraProvider host={cam.host} facesOff={false}>
      <Reader />
    </RoomCameraProvider>
  );
}

const settle = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

beforeEach(() => {
  localStorage.clear();
  // The terms gate has its own test below (docs/93 D26).
  acceptCurrentTerms();
  sent = [];
  cams.length = 0;
  pubs.length = 0;
  useRoomStore.getState().reset();
  useTransportStore.setState({ serverUrl: 'https://relay.test:4433' });
});

afterEach(() => {
  cleanup();
  clearLobbyIntent();
});

describe('useRoomCamera', () => {
  it('a room without the capability has no camera UI, and one that gains it does', () => {
    render(<View />);
    act(() => useRoomStore.getState().replaceState(roomState({ caps: 0 })));
    expect(camera.capable).toBe(false);
    expect(camera.canSend).toBe(false);
    // A static room's cameras are turned on (docs/93 D25): the UI appears,
    // and the camera stays off.
    act(() => useRoomStore.getState().replaceState(roomState()));
    expect(camera.capable).toBe(true);
    expect(camera.canSend).toBe(true);
    expect(camera.state).toBe('off');
    expect(sent).toEqual([]);
    act(() => useRoomStore.getState().replaceState(roomState({ caps: 0 })));
    expect(camera.capable).toBe(false);
  });

  it('a participant without the attach grant can watch but gets no Camera button (docs/93 D24)', () => {
    render(<View />);
    act(() => useRoomStore.getState().replaceState(roomState({ flags: 0 })));
    expect(camera.capable).toBe(true);
    expect(camera.canSend).toBe(false);
  });

  it('outside a provider it reports a room without cameras', () => {
    act(() => useRoomStore.getState().replaceState(roomState()));
    render(<Reader />);
    expect(camera.capable).toBe(false);
    camera.turnOn(); // and its actions do nothing
    expect(cams).toHaveLength(0);
  });
});

describe('useRoomCameraHost', () => {
  it('turns the camera on through the room session and off again', async () => {
    const view = render(<View />);
    act(() => {
      useRoomStore.getState().noteConnected();
      useRoomStore.getState().replaceState(roomState());
    });
    await settle();
    expect(camera.devices).toEqual([{ deviceId: 'cam-a', label: 'Front camera' }]);

    act(() => camera.turnOn());
    await settle();
    expect(camera.state).toBe('starting');
    expect(camera.localStream).toBe(cams[0].stream); // the self view's source
    expect(sent).toEqual([['start']]);
    expect(loadCameraOn()).toBe(true);

    const nonce = new Uint8Array(16).fill(4);
    act(() => events.onTicket(nonce, new Uint8Array([0xbe, 0xef])));
    await settle();
    expect(pubs).toHaveLength(1);
    expect(pubs[0].opts).toMatchObject({ serverUrl: 'https://relay.test:4433', ticketHex: 'beef' });
    act(() => pubs[0].cb.onMinted('CAM007', 'aa'.repeat(16)));
    expect(sent[1]).toEqual(['attach', 'CAM007', 'aa'.repeat(16), nonce]);
    expect(camera.state).toBe('on');

    act(() => camera.turnOff());
    expect(pubs[0].closes).toEqual([true]);
    expect(sent[2]).toEqual(['stop']);
    expect(cams[0].stopped).toBe(1);
    expect(camera).toMatchObject({ state: 'off', localStream: null });
    expect(loadCameraOn()).toBe(false);
    view.unmount();
  });

  it('the first start waits for the current terms: declined, nothing is opened or asked for', async () => {
    localStorage.clear();
    render(<View />);
    act(() => useRoomStore.getState().replaceState(roomState()));
    act(() => camera.turnOn());
    await settle();
    expect(terms.open).toBe(true);
    expect(cams).toHaveLength(0);
    expect(sent).toEqual([]);
    act(() => terms.cancel());
    await settle();
    expect(terms.open).toBe(false);
    expect(camera.state).toBe('off');
    expect(cams).toHaveLength(0);
    expect(sent).toEqual([]);
    expect(loadCameraOn()).toBe(false);

    act(() => camera.turnOn());
    act(() => terms.accept());
    await settle();
    expect(terms.open).toBe(false);
    expect(cams).toHaveLength(1);
    expect(sent).toEqual([['start']]);
  });

  // R98 (docs/101 D3): the lobby's camera.
  it("starts the lobby's camera once the room is joined, and only once", async () => {
    setLobbyIntent({ mic: false, camera: true });
    render(<View />);
    await settle();
    expect(cams).toHaveLength(0);
    act(() => {
      useRoomStore.getState().noteConnected();
      useRoomStore.getState().replaceState(roomState());
    });
    await settle();
    expect(cams).toHaveLength(1);
    expect(sent).toEqual([['start']]);
    act(() => useRoomStore.getState().replaceState(roomState({ seq: 4 })));
    await settle();
    expect(cams).toHaveLength(1);
    expect(takeLobbyCamera('AB2CD3')).toBeNull();
  });

  // Review of #990: the word is the room's whose lobby said it. Another room
  // (a grant's rejoin, a peek that failed) leaves it alone.
  it("another room's lobby camera is not this room's", async () => {
    setLobbyIntent({ mic: false, camera: true }, 'ZZ9ZZ9');
    render(<View />);
    act(() => {
      useRoomStore.getState().noteConnected();
      useRoomStore.getState().replaceState(roomState());
    });
    await settle();
    expect(cams).toHaveLength(0);
    expect(sent).toEqual([]);
  });

  it("the lobby's camera waits for the terms, as a click does", async () => {
    localStorage.clear();
    setLobbyIntent({ mic: false, camera: true });
    render(<View />);
    act(() => useRoomStore.getState().replaceState(roomState()));
    await settle();
    expect(terms.open).toBe(true);
    expect(cams).toHaveLength(0);
    act(() => terms.accept());
    await settle();
    expect(cams).toHaveLength(1);
  });

  it("the lobby's camera is dropped where this participant may not send one", async () => {
    setLobbyIntent({ mic: false, camera: true });
    render(<View />);
    act(() => useRoomStore.getState().replaceState(roomState({ flags: 0 })));
    await settle();
    expect(cams).toHaveLength(0);
    expect(sent).toEqual([]);
    expect(takeLobbyCamera('AB2CD3')).toBeNull();
  });

  it("the lobby's camera off, or no lobby, starts nothing", async () => {
    setLobbyIntent({ mic: true, camera: false });
    localStorage.setItem('gawk:camera-on', '1');
    render(<View />);
    act(() => useRoomStore.getState().replaceState(roomState()));
    await settle();
    expect(cams).toHaveLength(0);
    expect(sent).toEqual([]);
  });

  it('a rejected CameraStart renders its line', async () => {
    const view = render(<View />);
    act(() => useRoomStore.getState().replaceState(roomState()));
    act(() => camera.turnOn());
    await settle();
    act(() => events.onRejected(ROOM_COMMAND_CAMERA_START, ROOM_REJECT_LIMIT, 'room camera cap'));
    expect(camera).toMatchObject({ state: 'failed', reason: 'limit' });
    expect(view.getByTestId('line').textContent).toBe(
      'This room has as many cameras on as it allows. Try again when someone turns theirs off.',
    );
    expect(cams[0].stopped).toBe(1);
  });

  it('a rejected CameraWatch goes to the view ticket, not to the camera', async () => {
    render(<View />);
    act(() => useRoomStore.getState().replaceState(roomState()));
    const ticket = host.watch.ticket().then(
      () => 'resolved',
      (e: { kind: string }) => e.kind,
    );
    expect(sent).toEqual([['watch']]);
    act(() => events.onRejected(ROOM_COMMAND_CAMERA_WATCH, ROOM_REJECT_UNAVAILABLE, ''));
    expect(await ticket).toBe('unavailable');
    expect(camera.state).toBe('off');
  });

  it('leaving the room view releases the publisher and the camera', async () => {
    const view = render(<View />);
    act(() => useRoomStore.getState().replaceState(roomState()));
    act(() => camera.turnOn());
    await settle();
    act(() => events.onTicket(new Uint8Array(16), new Uint8Array([1])));
    await settle();
    act(() => pubs[0].cb.onMinted('CAM007', 'aa'.repeat(16)));
    view.unmount();
    expect(pubs[0].closes).toEqual([true]); // 4014
    expect(cams[0].stopped).toBe(1);
  });

  it('remembers the camera picked and "Mirror my view"', async () => {
    render(<View />);
    act(() => useRoomStore.getState().replaceState(roomState()));
    expect(camera.mirror).toBe(true);
    act(() => camera.setMirror(false));
    expect(camera.mirror).toBe(false);
    expect(loadMirror()).toBe(false);
    act(() => camera.selectDevice('cam-b'));
    expect(camera.deviceId).toBe('cam-b');
    expect(loadCameraDeviceId()).toBe('cam-b');
    act(() => camera.turnOn());
    await settle();
    expect(cams[0].choice).toEqual({ deviceId: 'cam-b' });
  });
});
