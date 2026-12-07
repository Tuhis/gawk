// The face player (R89, docs/93 D11, D20, D22, §5.4): one camera on screen.
// One /subscribe session opened with the room's view ticket, one
// VideoDecoder, no audio lane, and always the live edge: no deep buffer, no
// DVR, no striping, whatever the room's playback preset says. Presets are
// for streams; a face two seconds behind the voice is worse than a face that
// drops frames.
//
// It is a small controller, not a ViewerSession: that class's policy is a
// stream's (it waits on a stopped broadcast's code for a restart, it retries
// a full relay every 20 s, it reports every session to telemetry). A face's
// is this:
//   - it dials while it has a target and closes when the target is null
//     (the face left the screen, What to show is None, the tab is hidden);
//   - a session the relay refuses gets ONE fresh ticket and ONE more dial,
//     then the face is 'unavailable'. It never loops;
//   - a session that showed a picture and then dropped is dialled again a
//     few times, with the shared backoff;
//   - 4014 means the camera was turned off — unless the roster already names
//     another broadcast for the same person (a new camera attached inside
//     the publisher grace, D6), which is dialled at once, so the face never
//     shows as off in between;
//   - 4000 means the relay revoked this viewer: the participant the ticket
//     names was removed, banned or left (D22, §5.2 step 6). The face is
//     'unavailable' and that camera is not dialled again and no ticket asked
//     for it until the room session is somebody new (onReset). It blocks that
//     camera ID only: the relay can send 4000 for a race too, so a new
//     camera of the same person (a new roster entry) is watched normally;
//   - 4006 means an operator ended the camera: off, never dialled again;
//   - a new control connection or a change of the room's capabilities
//     (cameraWatch.ts onReset) closes the session and dials again with the
//     new ticket.
// Each attempt is one single-shot FacePipeline (facePipeline.ts), built by
// the FacePipelineFactory, which is the seam the tests fake.
//
// Telemetry: until R93 a face did not report at all. Now each attempt is one
// telemetry session, owned by its FacePipeline, and only in a call whose
// diagnostics box was ticked (docs/97 D4, D7); the policy above is unchanged.

import { log } from '../../../lib/logger';
import { isBroadcasterStopped, isCapacityRefusal, isTerminalViewerClose, reconnectDelayMs } from '../../../transport/reconnect';
import { CLOSE_CODE_BROADCAST_ENDED, CLOSE_CODE_SERVER_DRAINING } from '../../../transport/wire';
import type { CameraWatchLike } from './cameraWatch';

// - 'connecting': dialling, or waiting for the first picture or a ticket.
// - 'live': pictures are arriving.
// - 'off': no camera to show (none targeted, or it was turned off or ended).
// - 'unavailable': the camera is on but could not be watched.
export type FaceState = 'connecting' | 'live' | 'off' | 'unavailable';

export interface FacePipelineEnd {
  // The close code, when the session ended with one.
  closeCode: number | null;
  // The stream cannot be played here (no decoder for its codec).
  fatal: boolean;
}

export interface FacePipelineCallbacks {
  // A decoded frame. The receiver owns it and must close it.
  onFrame: (frame: VideoFrame) => void;
  // The session is over. Fired once, also after stop().
  onEnded: (end: FacePipelineEnd) => void;
}

// One subscribe attempt. start() rejects when the session never connected.
export interface FacePipelineHandle {
  start(): Promise<void>;
  stop(): Promise<void>;
}

export type FacePipelineFactory = (
  broadcastId: string,
  ticketHex: string,
  cb: FacePipelineCallbacks,
) => FacePipelineHandle;

export interface FacePlayerDeps {
  watch: CameraWatchLike;
  createPipeline: FacePipelineFactory;
  // The broadcast the roster names right now for whoever this face shows, or
  // null. Read when a session ends with 4014, to tell "turned off" from
  // "replaced by a new camera".
  currentId: () => string | null;
  // A decoded frame to draw. The receiver owns it and must close it.
  onFrame: (frame: VideoFrame) => void;
  onState: (state: FaceState) => void;
}

// How often a face that was showing a picture is dialled again after a drop.
export const FACE_RECONNECT_ATTEMPTS = 4;

export class FacePlayer {
  private readonly deps: FacePlayerDeps;
  private target: string | null = null;
  private state: FaceState = 'off';
  private pipeline: FacePipelineHandle | null = null;
  // Bumped whenever what is being dialled changes; an await that resumes
  // under another value stops.
  private seq = 0;
  // The current pipeline delivered a frame.
  private gotFrame = false;
  // The one fresh ticket after a refusal has been spent.
  private refreshed = false;
  private attempts = 0;
  // Cameras whose session the relay closed with 4000: the participant our
  // view ticket names may no longer watch them. Per camera ID, never for the
  // whole face, because a 4000 can also be a race. Cleared by the watch's
  // reset.
  private readonly revoked = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private release: (() => void) | null = null;
  private readonly offReset: () => void;
  private disposed = false;

  constructor(deps: FacePlayerDeps) {
    this.deps = deps;
    this.offReset = deps.watch.onReset(() => this.redial());
  }

  // Which camera to show; null closes the session (the face is off screen,
  // hidden, or has no camera). The same ID again changes nothing.
  setTarget(broadcastId: string | null): void {
    if (this.disposed || broadcastId === this.target) return;
    this.target = broadcastId;
    this.closeSession();
    if (broadcastId === null) {
      this.release?.();
      this.release = null;
      this.setState('off');
      return;
    }
    if (this.revoked.has(broadcastId)) {
      // Not for this participant any more: no dial, no ticket.
      this.setState('unavailable');
      return;
    }
    // Mounted: the room's ticket is kept fresh while this face is.
    this.release ??= this.deps.watch.retain();
    this.setState('connecting');
    void this.dial();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.target = null;
    this.closeSession();
    this.release?.();
    this.release = null;
    this.offReset();
  }

  // The view ticket was dropped for a new connection.
  private redial(): void {
    if (this.disposed) return;
    this.revoked.clear();
    if (this.target === null) return;
    this.closeSession();
    this.release ??= this.deps.watch.retain();
    this.setState('connecting');
    void this.dial();
  }

  // Stops whatever is dialled or scheduled and forgets its history.
  private closeSession(): void {
    this.seq++;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.refreshed = false;
    this.attempts = 0;
    const p = this.pipeline;
    this.pipeline = null;
    if (p) void p.stop().catch(() => {});
  }

  private async dial(ticket?: Promise<string>): Promise<void> {
    const seq = this.seq;
    const id = this.target;
    if (id === null) return;
    let ticketHex: string;
    try {
      ticketHex = await (ticket ?? this.deps.watch.ticket());
    } catch (e) {
      if (seq !== this.seq) return;
      log.info('face: no view ticket:', e);
      this.setState('unavailable');
      return;
    }
    if (seq !== this.seq) return;
    this.gotFrame = false;
    const pipeline: FacePipelineHandle = this.deps.createPipeline(id, ticketHex, {
      onFrame: (frame) => {
        if (this.pipeline !== pipeline) {
          frame.close();
          return;
        }
        this.gotFrame = true;
        this.attempts = 0;
        this.refreshed = false;
        this.setState('live');
        this.deps.onFrame(frame);
      },
      onEnded: (end) => this.handleEnded(pipeline, id, ticketHex, end, false),
    });
    this.pipeline = pipeline;
    pipeline.start().catch(() => this.handleEnded(pipeline, id, ticketHex, { closeCode: null, fatal: false }, true));
  }

  private handleEnded(
    pipeline: FacePipelineHandle,
    id: string,
    ticketHex: string,
    end: FacePipelineEnd,
    neverConnected: boolean,
  ): void {
    // A pipeline this player stopped itself (a new target, a reset) is not
    // an event.
    if (this.pipeline !== pipeline) return;
    this.pipeline = null;
    const code = end.closeCode;
    if (isBroadcasterStopped(code)) {
      // docs/93 §5.2 step 7: the roster naming the new ID is sent before the
      // old broadcast is ended, so it is already here when this fires.
      const next = this.deps.currentId();
      if (next !== null && next !== id) {
        this.target = next;
        this.closeSession();
        if (this.revoked.has(next)) {
          this.setState('unavailable');
          return;
        }
        this.setState('connecting');
        void this.dial();
        return;
      }
      this.setState('off');
      return;
    }
    if (code === CLOSE_CODE_BROADCAST_ENDED) {
      // Revoked (D22). The relay refuses this participant's tickets for this
      // camera from here on, so a new one would only be refused too. Another
      // camera is not blocked: a 4000 can also be a race.
      log.info('face: the relay closed the camera session for this participant.');
      this.revoked.add(id);
      this.release?.();
      this.release = null;
      this.setState('unavailable');
      return;
    }
    if (isTerminalViewerClose(code)) {
      // 4006: an operator ended the camera.
      this.setState('off');
      return;
    }
    if (end.fatal || isCapacityRefusal(code)) {
      this.setState('unavailable');
      return;
    }
    const dropped = this.gotFrame || (!neverConnected && code === CLOSE_CODE_SERVER_DRAINING);
    if (dropped) {
      // It was working: dial again, a bounded number of times.
      this.attempts++;
      if (this.attempts > FACE_RECONNECT_ATTEMPTS) {
        this.setState('unavailable');
        return;
      }
      this.setState('connecting');
      const seq = this.seq;
      this.timer = setTimeout(() => {
        this.timer = null;
        if (seq === this.seq) void this.dial();
      }, reconnectDelayMs(this.attempts, code));
      return;
    }
    // Refused: the dial was not answered, or the session closed before any
    // picture. One fresh ticket, one more dial, then give up (docs/93 D22).
    if (this.refreshed) {
      this.setState('unavailable');
      return;
    }
    this.refreshed = true;
    this.setState('connecting');
    void this.dial(this.deps.watch.refresh(ticketHex));
  }

  private setState(state: FaceState): void {
    if (state === this.state) return;
    this.state = state;
    if (!this.disposed) this.deps.onState(state);
  }
}
