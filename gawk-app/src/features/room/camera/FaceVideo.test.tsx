// @vitest-environment jsdom
//
// The face components against fake face sessions (R89 CM4, docs/93 D20, D22,
// §5.3, §5.4): a face holds a /subscribe session exactly while it is on
// screen, None and a hidden tab close them all, the ticket is fetched before
// any dial, and the self view is the local track.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { useRoomStore } from '../../../state/roomStore';
import {
  CLOSE_CODE_BROADCASTER_STOPPED,
  ROOM_CAP_CAMERA,
  ROOM_EVENT_CAMERA_ROSTER_UPDATED,
  ROOM_STATE_FLAG_ATTACH_OK,
  type RoomCamera,
  type RoomState,
} from '../../../transport/wire';
import { useCameraStore } from './cameraStore';
import { CameraWatch } from './cameraWatch';
import { FaceVideo, SelfView, coverCrop, resizeKeepingPicture } from './FaceVideo';
import type { FacePipelineCallbacks, FacePipelineHandle, FaceState } from './facePlayer';
import { RoomCameraProvider, cameraRoomInfo, type RoomCameraHost } from './RoomCamera';

class FakePipeline implements FacePipelineHandle {
  id: string;
  ticket: string;
  cb: FacePipelineCallbacks;
  stopped = false;
  constructor(id: string, ticket: string, cb: FacePipelineCallbacks) {
    this.id = id;
    this.ticket = ticket;
    this.cb = cb;
    pipelines.push(this);
  }
  async start() {}
  async stop() {
    this.stopped = true;
    this.cb.onEnded({ closeCode: null, fatal: false });
  }
  // The relay closes the session.
  end(closeCode: number | null) {
    this.stopped = true;
    this.cb.onEnded({ closeCode, fatal: false });
  }
  frame(width = 1280, height = 720) {
    const f = { displayWidth: width, displayHeight: height, close: vi.fn() } as unknown as VideoFrame;
    this.cb.onFrame(f);
    return f;
  }
}

const pipelines: FakePipeline[] = [];
const live = () => pipelines.filter((p) => !p.stopped);
let watches = 0;
let watch: CameraWatch;
let host: RoomCameraHost;
let offRoom: () => void;
const TTL = 60_000;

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

function roster(cameras: RoomCamera[]) {
  useRoomStore.getState().applyEvent({ seq: 3, kind: ROOM_EVENT_CAMERA_ROSTER_UPDATED, cameras, streamOwners: [] });
}

// Answers the CameraWatch that is out, as the relay would.
async function grant(ticket: number) {
  await act(async () => {
    watch.onViewTicket(TTL, new Uint8Array([ticket]));
    await vi.advanceTimersByTimeAsync(0);
  });
}

function Stage({ faces, facesOff = false }: { faces: number[]; facesOff?: boolean }) {
  return (
    <RoomCameraProvider host={host} facesOff={facesOff}>
      {faces.map((id) => (
        <FaceVideo key={id} participantId={id} name={`p${id}`} />
      ))}
    </RoomCameraProvider>
  );
}

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  document.dispatchEvent(new Event('visibilitychange'));
}

const drawn: unknown[][] = [];

beforeEach(() => {
  vi.useFakeTimers();
  pipelines.length = 0;
  drawn.length = 0;
  watches = 0;
  useRoomStore.getState().reset();
  useCameraStore.getState().reset();
  useRoomStore.getState().noteConnected();
  useRoomStore.getState().replaceState(roomState());
  watch = new CameraWatch({
    sendWatch: () => {
      watches++;
      return true;
    },
    room: cameraRoomInfo,
    now: () => Date.now(),
  });
  offRoom = useRoomStore.subscribe(() => watch.onRoomChange());
  host = {
    actions: { turnOn() {}, turnOff() {}, selectDevice() {}, switchFacing() {}, setMirror() {} },
    watch,
    createFacePipeline: (id, ticket, cb) => new FakePipeline(id, ticket, cb),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
    drawImage: (...args: unknown[]) => drawn.push(args),
  })) as never);
});

afterEach(() => {
  cleanup();
  offRoom();
  setHidden(false);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('coverCrop', () => {
  it('crops the sides of a wide picture for a square box, and the top and bottom for a wide one', () => {
    expect(coverCrop(1280, 720, 100, 100)).toEqual({ sx: 280, sy: 0, sw: 720, sh: 720 });
    expect(coverCrop(720, 1280, 160, 90)).toEqual({ sx: 0, sy: 437.5, sw: 720, sh: 405 });
    expect(coverCrop(1280, 720, 160, 90)).toEqual({ sx: 0, sy: 0, sw: 1280, sh: 720 });
  });

  it('does not divide by a box that has no size yet', () => {
    expect(coverCrop(1280, 720, 0, 0)).toEqual({ sx: 0, sy: 0, sw: 1280, sh: 720 });
  });
});

describe('FaceVideo', () => {
  it('gets the room ticket first, then opens one session per face on screen', async () => {
    roster([
      { participantId: 2, broadcastId: 'CAM002', live: true },
      { participantId: 3, broadcastId: 'CAM003', live: true },
    ]);
    render(<Stage faces={[2, 3]} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(watches).toBe(1); // one ticket for both faces
    expect(pipelines).toHaveLength(0); // and no dial before it is in
    await grant(0xa1);
    expect(pipelines.map((p) => [p.id, p.ticket])).toEqual([
      ['CAM002', 'a1'],
      ['CAM003', 'a1'],
    ]);
    expect(screen.getAllByTestId('face-video').map((c) => c.dataset.state)).toEqual(['connecting', 'connecting']);
    act(() => {
      pipelines[0].frame();
    });
    expect(screen.getAllByTestId('face-video')[0].dataset.state).toBe('live');
    expect(screen.getAllByTestId('face-video')[0].getAttribute('aria-label')).toBe('p2’s camera');
  });

  it('draws the frame cropped to its box and closes it', async () => {
    roster([{ participantId: 2, broadcastId: 'CAM002', live: true }]);
    render(<Stage faces={[2]} />);
    await grant(1);
    const canvas = screen.getByTestId('face-video') as HTMLCanvasElement;
    canvas.width = 100;
    canvas.height = 100;
    let f!: VideoFrame;
    act(() => {
      f = pipelines[0].frame(1280, 720);
    });
    expect(drawn).toEqual([[f, 280, 0, 720, 720, 0, 0, 100, 100]]);
    expect(f.close).toHaveBeenCalledTimes(1);
  });

  it('a face that leaves the screen closes its session, and the others keep theirs', async () => {
    roster([
      { participantId: 2, broadcastId: 'CAM002', live: true },
      { participantId: 3, broadcastId: 'CAM003', live: true },
    ]);
    const view = render(<Stage faces={[2, 3]} />);
    await grant(1);
    view.rerender(<Stage faces={[3]} />);
    expect(pipelines.find((p) => p.id === 'CAM002')!.stopped).toBe(true);
    expect(live().map((p) => p.id)).toEqual(['CAM003']);
    expect(pipelines).toHaveLength(2); // the remaining face was not re-dialled
  });

  it('What to show → None closes every face session, and leaving None opens them again', async () => {
    roster([
      { participantId: 2, broadcastId: 'CAM002', live: true },
      { participantId: 3, broadcastId: 'CAM003', live: true },
    ]);
    const view = render(<Stage faces={[2, 3]} />);
    await grant(1);
    expect(live()).toHaveLength(2);
    view.rerender(<Stage faces={[2, 3]} facesOff />);
    expect(live()).toHaveLength(0);
    expect(screen.getAllByTestId('face-video').map((c) => c.dataset.state)).toEqual(['off', 'off']);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TTL);
    });
    expect(pipelines).toHaveLength(2); // nothing downloads under None
    expect(watches).toBe(1); // and the ticket is not renewed for nobody

    view.rerender(<Stage faces={[2, 3]} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    // The ticket ran out meanwhile: a fresh one first, then the dials.
    expect(watches).toBe(2);
    expect(live()).toHaveLength(0);
    await grant(2);
    expect(live().map((p) => [p.id, p.ticket])).toEqual([
      ['CAM002', '02'],
      ['CAM003', '02'],
    ]);
  });

  it('a hidden tab closes every face session, and a visible one opens them again', async () => {
    roster([{ participantId: 2, broadcastId: 'CAM002', live: true }]);
    render(<Stage faces={[2]} />);
    await grant(1);
    act(() => setHidden(true));
    expect(live()).toHaveLength(0);
    act(() => setHidden(false));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(live().map((p) => p.id)).toEqual(['CAM002']);
  });

  it('paused closes the session without unmounting', async () => {
    roster([{ participantId: 2, broadcastId: 'CAM002', live: true }]);
    const view = render(
      <RoomCameraProvider host={host} facesOff={false}>
        <FaceVideo participantId={2} />
      </RoomCameraProvider>,
    );
    await grant(1);
    view.rerender(
      <RoomCameraProvider host={host} facesOff={false}>
        <FaceVideo participantId={2} paused />
      </RoomCameraProvider>,
    );
    expect(live()).toHaveLength(0);
    expect(screen.getByTestId('face-video').dataset.state).toBe('off');
  });

  it('a face mounting after the ticket expired gets a fresh one first', async () => {
    roster([{ participantId: 2, broadcastId: 'CAM002', live: true }]);
    const view = render(<Stage faces={[2]} />);
    await grant(1);
    view.rerender(<Stage faces={[]} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TTL + 1);
    });
    view.rerender(<Stage faces={[2]} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(watches).toBe(2);
    expect(live()).toHaveLength(0); // not dialled with the expired ticket
    await grant(2);
    expect(live().map((p) => p.ticket)).toEqual(['02']);
  });

  it('a person with no camera has no session; one opens when their camera appears', async () => {
    render(<Stage faces={[2]} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(watches).toBe(0);
    expect(screen.getByTestId('face-video').dataset.state).toBe('off');
    act(() => roster([{ participantId: 2, broadcastId: 'CAM002', live: true }]));
    await grant(1);
    expect(live().map((p) => p.id)).toEqual(['CAM002']);
    // The camera is turned off: the roster drops it and the session closes.
    act(() => roster([]));
    expect(live()).toHaveLength(0);
    expect(screen.getByTestId('face-video').dataset.state).toBe('off');
  });

  it('a session closing with 4014 while the roster already names a new ID re-dials it and never renders as off', async () => {
    roster([{ participantId: 2, broadcastId: 'CAM002', live: true }]);
    const states: FaceState[] = [];
    render(
      <RoomCameraProvider host={host} facesOff={false}>
        <FaceVideo participantId={2} onState={(s) => states.push(s)} />
      </RoomCameraProvider>,
    );
    await grant(1);
    act(() => {
      pipelines[0].frame();
    });
    // One network read: the roster naming the new camera, then the old
    // session's 4014, before React has rendered anything.
    await act(async () => {
      roster([{ participantId: 2, broadcastId: 'CAM099', live: true }]);
      pipelines[0].end(CLOSE_CODE_BROADCASTER_STOPPED);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(live().map((p) => p.id)).toEqual(['CAM099']);
    act(() => {
      live()[0].frame();
    });
    expect(states).not.toContain('off');
    expect(screen.getByTestId('face-video').dataset.state).toBe('live');
    expect(pipelines).toHaveLength(2); // one dial for the new camera, not two
  });

  it('after a control reconnect it drops the ticket and gets a new one before re-dialling any face', async () => {
    roster([
      { participantId: 2, broadcastId: 'CAM002', live: true },
      { participantId: 3, broadcastId: 'CAM003', live: true },
    ]);
    render(<Stage faces={[2, 3]} />);
    await grant(1);
    expect(live()).toHaveLength(2);
    // The control session reconnects: a new connection, a new participant ID,
    // and the relay's fresh roster with the same cameras.
    await act(async () => {
      useRoomStore.getState().setStatus('reconnecting');
      useRoomStore.getState().noteConnected();
      useRoomStore.getState().replaceState(roomState({ yourId: 12 }));
      roster([
        { participantId: 2, broadcastId: 'CAM002', live: true },
        { participantId: 3, broadcastId: 'CAM003', live: true },
      ]);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(live()).toHaveLength(0); // the old sessions are closed
    expect(watches).toBe(2); // a new ticket is asked for
    expect(pipelines).toHaveLength(2); // and nothing is dialled without it
    await grant(7);
    expect(live().map((p) => [p.id, p.ticket])).toEqual([
      ['CAM002', '07'],
      ['CAM003', '07'],
    ]);
  });

  it('outside a camera room it shows nothing and dials nothing', async () => {
    roster([{ participantId: 2, broadcastId: 'CAM002', live: true }]);
    render(<FaceVideo participantId={2} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(watches).toBe(0);
    expect(pipelines).toHaveLength(0);
    expect(screen.getByTestId('face-video').dataset.state).toBe('off');
  });

  it('a face by broadcast ID plays that camera', async () => {
    render(
      <RoomCameraProvider host={host} facesOff={false}>
        <FaceVideo broadcastId="CAM050" />
      </RoomCameraProvider>,
    );
    await grant(1);
    expect(live().map((p) => p.id)).toEqual(['CAM050']);
  });
});

describe('the self view', () => {
  const stream = { id: 'local' } as unknown as MediaStream;

  it('your own face is the local track, mirrored, and never a session', async () => {
    roster([{ participantId: 7, broadcastId: 'CAM007', live: true }]);
    useCameraStore.getState().set({ state: 'on', localStream: stream });
    render(<Stage faces={[7]} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const video = screen.getByTestId('self-view') as HTMLVideoElement;
    expect(video.srcObject).toBe(stream);
    expect(video.muted).toBe(true);
    expect(video.dataset.mirrored).toBe('true');
    expect(video.style.transform).toBe('scaleX(-1)');
    expect(video.style.objectFit).toBe('cover');
    expect(screen.queryByTestId('face-video')).toBeNull();
    expect(pipelines).toHaveLength(0);
    expect(watches).toBe(0);
  });

  it('"Mirror my view" off shows it unmirrored', () => {
    useCameraStore.getState().set({ state: 'on', localStream: stream, mirror: false });
    render(<SelfView />);
    const video = screen.getByTestId('self-view') as HTMLVideoElement;
    expect(video.dataset.mirrored).toBe('false');
    expect(video.style.transform).toBe('');
  });

  it('renders nothing while the camera is not open, and lets go of the stream when it closes', () => {
    const view = render(<SelfView />);
    expect(screen.queryByTestId('self-view')).toBeNull();
    act(() => useCameraStore.getState().set({ state: 'on', localStream: stream }));
    const video = screen.getByTestId('self-view') as HTMLVideoElement;
    expect(video.srcObject).toBe(stream);
    act(() => useCameraStore.getState().set({ state: 'off', localStream: null }));
    expect(video.srcObject).toBeNull();
    expect(screen.queryByTestId('self-view')).toBeNull();
    view.unmount();
  });
});

// Found in a real browser (docs/93 CM8): setting a canvas's width or height
// clears it, so a face whose box changed size (the speaker's bubble growing,
// tiles reflowing) showed the initial behind it until the next frame came.
describe('resizeKeepingPicture', () => {
  interface Draw {
    on: string;
    args: unknown[];
  }
  const fakeCanvas = (name: string, width: number, height: number, draws: Draw[]) => ({
    name,
    width,
    height,
    getContext: () => ({ drawImage: (...args: unknown[]) => draws.push({ on: name, args }) }),
  });

  it('redraws what the canvas showed, cropped to the new shape, after the size change cleared it', () => {
    const draws: Draw[] = [];
    const canvas = fakeCanvas('face', 80, 80, draws);
    const scratch = fakeCanvas('scratch', 0, 0, draws);
    resizeKeepingPicture(canvas as unknown as HTMLCanvasElement, 160, 80, () => scratch as unknown as HTMLCanvasElement);
    expect([canvas.width, canvas.height]).toEqual([160, 80]);
    // The old picture is saved at its own size first…
    expect([scratch.width, scratch.height]).toEqual([80, 80]);
    expect(draws[0]).toEqual({ on: 'scratch', args: [canvas, 0, 0] });
    // …and put back filling the new box: an 80×80 picture in a 2:1 box shows
    // its middle 80×40.
    expect(draws[1]).toEqual({ on: 'face', args: [scratch, 0, 20, 80, 40, 0, 0, 160, 80] });
  });

  it('touches nothing when the size is the same', () => {
    const draws: Draw[] = [];
    const canvas = fakeCanvas('face', 80, 80, draws);
    resizeKeepingPicture(canvas as unknown as HTMLCanvasElement, 80, 80, () => {
      throw new Error('no scratch canvas is needed');
    });
    expect(draws).toEqual([]);
  });

  it('still resizes where the picture cannot be copied', () => {
    const canvas = { width: 80, height: 80, getContext: () => null };
    resizeKeepingPicture(canvas as unknown as HTMLCanvasElement, 132, 132, () => {
      throw new Error('no canvas here');
    });
    expect([canvas.width, canvas.height]).toEqual([132, 132]);
  });
});
