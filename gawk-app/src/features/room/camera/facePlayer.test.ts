// One face's session policy against fake pipelines (R89 CM4, docs/93 D20,
// D22, §5.4): dial with the room's ticket, close when there is nothing to
// show, one fresh ticket after a refusal, the 4014 re-dial onto a new camera.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLOSE_CODE_BROADCASTER_STOPPED,
  CLOSE_CODE_BROADCAST_ENDED,
  CLOSE_CODE_RELAY_FULL,
  CLOSE_CODE_SERVER_DRAINING,
  CLOSE_CODE_TERMINATED_BY_OPERATOR,
} from '../../../transport/wire';
import { CameraViewError, type CameraWatchLike } from './cameraWatch';
import {
  FACE_RECONNECT_ATTEMPTS,
  FacePlayer,
  type FacePipelineCallbacks,
  type FacePipelineHandle,
  type FaceState,
} from './facePlayer';

class FakePipeline implements FacePipelineHandle {
  id: string;
  ticket: string;
  cb: FacePipelineCallbacks;
  stopped = 0;
  constructor(id: string, ticket: string, cb: FacePipelineCallbacks) {
    this.id = id;
    this.ticket = ticket;
    this.cb = cb;
  }
  async start() {
    if (refuse.has(this.id)) throw new Error('refused');
  }
  async stop() {
    this.stopped++;
    this.cb.onEnded({ closeCode: null, fatal: false });
  }
  frame() {
    const f = { close: vi.fn() } as unknown as VideoFrame;
    this.cb.onFrame(f);
    return f;
  }
}

class FakeWatch implements CameraWatchLike {
  current = 'aa';
  fail: CameraViewError | null = null;
  asked = 0;
  refreshed: string[] = [];
  retained = 0;
  resets = new Set<() => void>();
  // When set, ticket() waits for it.
  hold: Promise<void> | null = null;
  async ticket() {
    this.asked++;
    if (this.hold) await this.hold;
    if (this.fail) throw this.fail;
    return this.current;
  }
  async refresh(stale: string) {
    this.refreshed.push(stale);
    if (this.fail) throw this.fail;
    this.current = `${stale}+`;
    return this.current;
  }
  retain() {
    this.retained++;
    return () => {
      this.retained--;
    };
  }
  onReset(fn: () => void) {
    this.resets.add(fn);
    return () => this.resets.delete(fn);
  }
  reset(next: string) {
    this.current = next;
    for (const fn of [...this.resets]) fn();
  }
}

const refuse = new Set<string>();

function rig() {
  const r = {
    watch: new FakeWatch(),
    pipelines: [] as FakePipeline[],
    states: [] as FaceState[],
    frames: [] as VideoFrame[],
    rosterId: null as string | null,
    player: null as unknown as FacePlayer,
  };
  r.player = new FacePlayer({
    watch: r.watch,
    createPipeline: (id, ticket, cb) => {
      const p = new FakePipeline(id, ticket, cb);
      r.pipelines.push(p);
      return p;
    },
    currentId: () => r.rosterId,
    onFrame: (f) => r.frames.push(f),
    onState: (s) => r.states.push(s),
  });
  return r;
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const last = <T,>(a: T[]) => a[a.length - 1];

beforeEach(() => {
  vi.useFakeTimers();
  refuse.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('FacePlayer', () => {
  it('dials one session with the room ticket and goes live on the first picture', async () => {
    const r = rig();
    r.player.setTarget('CAM001');
    await flush();
    expect(r.pipelines).toHaveLength(1);
    expect(r.pipelines[0]).toMatchObject({ id: 'CAM001', ticket: 'aa' });
    expect(r.states).toEqual(['connecting']);
    const f = r.pipelines[0].frame();
    expect(r.frames).toEqual([f]);
    expect(r.states).toEqual(['connecting', 'live']);
    expect(r.watch.retained).toBe(1);
  });

  it('a face that leaves the screen closes its session and stops keeping the ticket fresh', async () => {
    const r = rig();
    r.player.setTarget('CAM001');
    await flush();
    r.pipelines[0].frame();
    r.player.setTarget(null);
    expect(r.pipelines[0].stopped).toBe(1);
    expect(last(r.states)).toBe('off');
    expect(r.watch.retained).toBe(0);
    // A frame that was already in flight is closed, not drawn.
    const late = r.pipelines[0].frame();
    expect(late.close).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.pipelines).toHaveLength(1); // and nothing dials again
  });

  it('dispose closes the session', async () => {
    const r = rig();
    r.player.setTarget('CAM001');
    await flush();
    r.player.dispose();
    expect(r.pipelines[0].stopped).toBe(1);
    expect(r.watch.retained).toBe(0);
    expect(r.watch.resets.size).toBe(0);
  });

  it('a target that goes away while the ticket is awaited dials nothing', async () => {
    const r = rig();
    let open!: () => void;
    r.watch.hold = new Promise<void>((res) => (open = res));
    r.player.setTarget('CAM001');
    r.player.setTarget(null);
    open();
    await flush();
    expect(r.pipelines).toEqual([]);
  });

  it('the same target again does not re-dial', async () => {
    const r = rig();
    r.player.setTarget('CAM001');
    await flush();
    r.player.setTarget('CAM001');
    await flush();
    expect(r.pipelines).toHaveLength(1);
  });

  it('a refused subscribe gets a fresh ticket once and one more dial, then the face is not available', async () => {
    const r = rig();
    refuse.add('CAM001');
    r.player.setTarget('CAM001');
    await flush();
    await flush();
    expect(r.watch.refreshed).toEqual(['aa']);
    expect(r.pipelines.map((p) => p.ticket)).toEqual(['aa', 'aa+']);
    expect(last(r.states)).toBe('unavailable');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(r.pipelines).toHaveLength(2); // never loops
    expect(r.watch.refreshed).toEqual(['aa']);
  });

  it('a session the relay closes before any picture counts as a refusal too', async () => {
    const r = rig();
    r.player.setTarget('CAM001');
    await flush();
    r.pipelines[0].cb.onEnded({ closeCode: 403, fatal: false });
    await flush();
    expect(r.pipelines).toHaveLength(2);
    expect(r.pipelines[1].ticket).toBe('aa+');
    r.pipelines[1].frame();
    expect(last(r.states)).toBe('live');
  });

  it('no ticket at all shows the face as not available', async () => {
    const r = rig();
    r.watch.fail = new CameraViewError('unavailable');
    r.player.setTarget('CAM001');
    await flush();
    expect(r.pipelines).toEqual([]);
    expect(last(r.states)).toBe('unavailable');
  });

  it('a face that was live and dropped is dialled again and goes live again', async () => {
    const r = rig();
    r.player.setTarget('CAM001');
    await flush();
    r.pipelines[0].frame();
    r.pipelines[0].cb.onEnded({ closeCode: null, fatal: false });
    expect(last(r.states)).toBe('connecting');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(r.pipelines).toHaveLength(2);
    expect(r.watch.refreshed).toEqual([]); // a drop is not a refusal: the same ticket
    r.pipelines[1].frame();
    expect(last(r.states)).toBe('live');
  });

  it('a face that dropped and cannot come back ends as not available, never looping', async () => {
    const r = rig();
    r.player.setTarget('CAM001');
    await flush();
    r.pipelines[0].frame();
    r.pipelines[0].cb.onEnded({ closeCode: null, fatal: false });
    await vi.advanceTimersByTimeAsync(1_000);
    // The redial shows nothing and ends: one fresh ticket, one more dial.
    r.pipelines[1].cb.onEnded({ closeCode: null, fatal: false });
    await flush();
    expect(r.watch.refreshed).toEqual(['aa']);
    r.pipelines[2].cb.onEnded({ closeCode: null, fatal: false });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(r.pipelines).toHaveLength(3);
    expect(last(r.states)).toBe('unavailable');
  });

  it('drains without a picture in between are redialled a bounded number of times', async () => {
    const r = rig();
    r.player.setTarget('CAM001');
    await flush();
    for (let i = 0; i <= FACE_RECONNECT_ATTEMPTS; i++) {
      last(r.pipelines).cb.onEnded({ closeCode: CLOSE_CODE_SERVER_DRAINING, fatal: false });
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(r.pipelines).toHaveLength(FACE_RECONNECT_ATTEMPTS + 1);
    expect(last(r.states)).toBe('unavailable');
  });

  it('a drain (4002) redials, and a full relay or an undecodable camera does not', async () => {
    const r = rig();
    r.player.setTarget('CAM001');
    await flush();
    r.pipelines[0].cb.onEnded({ closeCode: CLOSE_CODE_SERVER_DRAINING, fatal: false });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(r.pipelines).toHaveLength(2);
    expect(r.watch.refreshed).toEqual([]);
    r.pipelines[1].cb.onEnded({ closeCode: CLOSE_CODE_RELAY_FULL, fatal: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(last(r.states)).toBe('unavailable');
    expect(r.pipelines).toHaveLength(2);

    const r2 = rig();
    r2.player.setTarget('CAM001');
    await flush();
    r2.pipelines[0].cb.onEnded({ closeCode: null, fatal: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(last(r2.states)).toBe('unavailable');
    expect(r2.pipelines).toHaveLength(1);
  });

  it('4014 with the roster unchanged is a camera turned off', async () => {
    const r = rig();
    r.rosterId = 'CAM001';
    r.player.setTarget('CAM001');
    await flush();
    r.pipelines[0].frame();
    r.pipelines[0].cb.onEnded({ closeCode: CLOSE_CODE_BROADCASTER_STOPPED, fatal: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(last(r.states)).toBe('off');
    expect(r.pipelines).toHaveLength(1);
  });

  // docs/93 D22, §5.2 step 6: the relay revoked this viewer (removed, banned
  // or left) and closed the session with 4000, in-band notice first.
  it('4000 is a viewer that may no longer watch: not available, no re-dial, no ticket asked for', async () => {
    const r = rig();
    r.rosterId = 'CAM001';
    r.player.setTarget('CAM001');
    await flush();
    r.pipelines[0].frame();
    const asked = r.watch.asked;
    r.pipelines[0].cb.onEnded({ closeCode: CLOSE_CODE_BROADCAST_ENDED, fatal: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(last(r.states)).toBe('unavailable');
    expect(r.pipelines).toHaveLength(1);
    expect(r.watch.asked).toBe(asked);
    expect(r.watch.refreshed).toEqual([]);

    // The same camera again (it left the screen and came back): still nothing.
    r.player.setTarget(null);
    r.player.setTarget('CAM001');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.pipelines).toHaveLength(1);
    expect(r.watch.asked).toBe(asked);
    expect(last(r.states)).toBe('unavailable');

    // Before any picture, too: it is not a refusal to answer with a new ticket.
    const early = rig();
    early.player.setTarget('CAM001');
    await flush();
    early.pipelines[0].cb.onEnded({ closeCode: CLOSE_CODE_BROADCAST_ENDED, fatal: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(last(early.states)).toBe('unavailable');
    expect(early.pipelines).toHaveLength(1);
    expect(early.watch.refreshed).toEqual([]);
  });

  // The relay can send 4000 for a race too (a camera subscribe that finds no
  // hub, on an older relay). It blocks the camera it closed, never the next.
  it('a 4000 blocks only that camera: a new camera for the face is watched normally', async () => {
    const r = rig();
    r.rosterId = 'CAM001';
    r.player.setTarget('CAM001');
    await flush();
    r.pipelines[0].cb.onEnded({ closeCode: CLOSE_CODE_BROADCAST_ENDED, fatal: false });
    await flush();
    expect(last(r.states)).toBe('unavailable');

    r.rosterId = 'CAM002';
    r.player.setTarget('CAM002');
    await flush();
    expect(r.pipelines).toHaveLength(2);
    expect(r.pipelines[1].id).toBe('CAM002');
    r.pipelines[1].frame();
    expect(last(r.states)).toBe('live');

    // And the 4014 hand-over onto a new camera is not blocked either.
    r.rosterId = 'CAM003';
    r.pipelines[1].cb.onEnded({ closeCode: CLOSE_CODE_BROADCASTER_STOPPED, fatal: false });
    await flush();
    expect(r.pipelines).toHaveLength(3);
    expect(r.pipelines[2].id).toBe('CAM003');
  });

  it('a revoked face watches again once the room session is somebody new', async () => {
    const r = rig();
    r.player.setTarget('CAM001');
    await flush();
    r.pipelines[0].cb.onEnded({ closeCode: CLOSE_CODE_BROADCAST_ENDED, fatal: false });
    r.watch.reset('bb');
    await flush();
    expect(r.pipelines).toHaveLength(2);
    expect(r.pipelines[1].ticket).toBe('bb');
    r.pipelines[1].frame();
    expect(last(r.states)).toBe('live');
  });

  it('4006 is a camera an operator ended: off, and never dialled again', async () => {
    const r = rig();
    r.rosterId = 'CAM001';
    r.player.setTarget('CAM001');
    await flush();
    r.pipelines[0].frame();
    r.pipelines[0].cb.onEnded({ closeCode: CLOSE_CODE_TERMINATED_BY_OPERATOR, fatal: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(last(r.states)).toBe('off');
    expect(r.pipelines).toHaveLength(1);
    expect(r.watch.refreshed).toEqual([]);
  });

  it('4014 while the roster already names a new ID re-dials the new ID and never shows as off', async () => {
    const r = rig();
    r.rosterId = 'CAM001';
    r.player.setTarget('CAM001');
    await flush();
    r.pipelines[0].frame();
    // The relay sent the roster with the new camera before ending the old one.
    r.rosterId = 'CAM002';
    r.pipelines[0].cb.onEnded({ closeCode: CLOSE_CODE_BROADCASTER_STOPPED, fatal: false });
    await flush();
    expect(r.pipelines).toHaveLength(2);
    expect(r.pipelines[1].id).toBe('CAM002');
    r.pipelines[1].frame();
    expect(r.states).not.toContain('off');
    expect(r.states).toEqual(['connecting', 'live', 'connecting', 'live']);
    // The view catching up with the roster afterwards changes nothing.
    r.player.setTarget('CAM002');
    await flush();
    expect(r.pipelines).toHaveLength(2);
  });

  it('a new target while live swaps the session without passing through off', async () => {
    const r = rig();
    r.player.setTarget('CAM001');
    await flush();
    r.pipelines[0].frame();
    r.player.setTarget('CAM002');
    await flush();
    expect(r.pipelines[0].stopped).toBe(1);
    expect(r.pipelines[1].id).toBe('CAM002');
    expect(r.states).not.toContain('off');
  });

  it('after a control reconnect the session closes and the next dial uses the new ticket', async () => {
    const r = rig();
    r.player.setTarget('CAM001');
    await flush();
    r.pipelines[0].frame();
    let open!: () => void;
    r.watch.hold = new Promise<void>((res) => (open = res));
    r.watch.reset('bb');
    await flush();
    expect(r.pipelines[0].stopped).toBe(1);
    expect(r.pipelines).toHaveLength(1); // nothing is dialled before the new ticket is in
    open();
    await flush();
    expect(r.pipelines).toHaveLength(2);
    expect(r.pipelines[1].ticket).toBe('bb');
  });

  it('a reset while no camera is targeted dials nothing', async () => {
    const r = rig();
    r.watch.reset('bb');
    await flush();
    expect(r.pipelines).toEqual([]);
  });
});
