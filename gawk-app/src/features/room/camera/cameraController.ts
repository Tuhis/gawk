// The room camera's state machine (R89, docs/93 D6, D7, D24, D25, §5.3).
// DOM-free: every effect goes through CameraControllerDeps, so the whole
// lifecycle — capture, ticket, publish, attach, the ways it ends — is
// unit-tested with fakes. The model is voiceController.ts.
//
//   turnOn ─▶ open the camera ─▶ CameraStart on the room session
//          ─▶ CameraTicket ─▶ CameraPublisher (/publish?camera=<ticket>)
//          ─▶ the relay mints an ID ─▶ CameraAttach ─▶ on
//
// The camera is opened BEFORE the ticket is asked for: a ticket lives 30 s
// (D7) and a permission prompt can sit longer than that.
//
// A camera is one capture and, over its life, any number of publishers: the
// capture stays open across everything below, and each publisher is a new
// broadcast with a new ID. A camera never reclaims `/publish/<id>` (D6).
//
// How a camera ends, and what happens next:
//   - turnOff: the publisher closes with 4014 and CameraStop is sent.
//   - The publisher session drops (no close code, a lost path, any code but
//     4000 and 4006; the control session still up): a new ticket at once, and
//     a new broadcast attached inside the relay's 10 s grace; then twice more
//     with a pause, then 'failed' ('lost').
//   - The relay ended it (4000: §5.2 steps 7 and 8). Not a drop, and the
//     close asks for nothing. A new camera starts only on the room session's
//     own signal that this browser is, or the room has, somebody new: a new
//     connection, a new participant ID, or a new RoomState (a resync after a
//     home move that kept the ID). With no such signal inside
//     CAMERA_ENDED_WAIT_MS the camera is 'failed' ('relay-ended').
//   - The control session reconnected, or the room got a new home: this
//     browser is a new participant with no camera, so a camera that was on is
//     closed and started again as a new one.
//   - The relay's in-band moderation notice (4006): 'ended'. No new ticket —
//     the relay would refuse it, and a killed face must not come back.
//   - A RoomState without the camera capability (a static room's cameras were
//     turned off, D25): the publisher closes and nothing is asked for again.
//     A RoomState that adds the capability starts nothing.
//   - CameraStart refused, the camera could not be opened, no codec: 'failed'
//     with a typed reason (cameraCopy.ts has the line for each).
// Every ending releases what was acquired: the camera track, the encoder and
// the WebTransport session.

import { log } from '../../../lib/logger';
import {
  CameraCaptureError,
  type CameraCaptureFailure,
  type CameraCaptureLike,
  type CameraChoice,
  type CameraDevice,
  type CameraFacing,
} from '../../../media/camera';
import type {
  CameraPublisherCallbacks,
  CameraPublisherGone,
  CameraPublisherLike,
} from '../../../transport/camera-publisher';
import { bytesToHex } from '../../../transport/connection';
import {
  ROOM_COMMAND_CAMERA_ATTACH,
  ROOM_COMMAND_CAMERA_START,
  ROOM_REJECT_FORBIDDEN,
  ROOM_REJECT_LIMIT,
  ROOM_REJECT_UNSUPPORTED,
} from '../../../transport/wire';

// - 'off': not sending, and nothing to say about it.
// - 'starting': on its way: opening the camera, waiting for a ticket, or
//   publishing again after a drop.
// - 'on': published and attached.
// - 'failed': it could not start or could not be kept up (reason says why).
// - 'ended': an operator ended it (reason 'moderated').
export type CameraState = 'off' | 'starting' | 'on' | 'failed' | 'ended';

// Why the camera is 'failed' or 'ended'. Structural, never from messages.
export type CameraFailure =
  // Opening the camera (media/camera.ts).
  | 'denied'
  | 'no-device'
  | 'in-use'
  | 'no-capture'
  | 'capture'
  // The relay's answer to CameraStart (ROOM_REJECT_*).
  | 'unsupported'
  | 'forbidden'
  | 'limit'
  | 'unavailable'
  // No codec could be negotiated, or the encoder failed.
  | 'encoder'
  // The publish kept failing or dropping.
  | 'lost'
  // The relay ended the camera (4000) and the room gave no reason to start a
  // new one.
  | 'relay-ended'
  // An operator ended the camera.
  | 'moderated';

export interface CameraViewState {
  state: CameraState;
  reason: CameraFailure | null;
  // The local track's stream while the camera is open: the self view's
  // source, never a round trip through the relay.
  localStream: MediaStream | null;
  // The cameras this browser lists (labels are empty before the permission).
  devices: CameraDevice[];
  // The camera in use, or the one chosen for the next start.
  deviceId: string | null;
  // Which way the open camera faces; null where it does not say (a desktop
  // webcam), and then there is nothing to switch.
  facing: CameraFacing | null;
}

export const INITIAL_CAMERA_STATE: CameraViewState = {
  state: 'off',
  reason: null,
  localStream: null,
  devices: [],
  deviceId: null,
  facing: null,
};

// What the controller needs to know about the room session, read fresh.
export interface CameraRoomInfo {
  // 'joined': a RoomState is in and commands can be sent. 'waiting':
  // connecting or reconnecting. 'gone': ended, failed, or no room.
  status: 'joined' | 'waiting' | 'gone';
  // The room has cameras and this participant asked for them (D3).
  capable: boolean;
  // Which connection of the control session, and who we are on it: a change
  // of either makes this browser a new participant.
  connection: number;
  yourId: number;
  // The RoomState's capability bits, compared to notice a change (D25).
  caps: number;
  // How many RoomStates the store has taken, ever. One more on the same
  // connection is a resync: the room may have a new home, which starts its
  // participant IDs from 1 again, so the ID alone cannot tell.
  states: number;
  // The broadcast ID the camera roster names for this participant, or null.
  ownCameraId: string | null;
}

export interface CameraControllerDeps {
  // The three commands; false when no joined session could carry one.
  sendStart: () => boolean;
  sendAttach: (broadcastId: string, resumeTokenHex: string, nonce: Uint8Array) => boolean;
  sendStop: () => boolean;
  room: () => CameraRoomInfo;
  openCamera: (choice: CameraChoice) => Promise<CameraCaptureLike>;
  listCameras: () => Promise<CameraDevice[]>;
  createPublisher: (ticketHex: string, cb: CameraPublisherCallbacks) => CameraPublisherLike;
  onChange: (state: CameraViewState) => void;
  // The remembered device is gone: forget it (cameraPrefs.ts).
  forgetDevice?: () => void;
}

// A CameraStart nobody answered.
export const CAMERA_TICKET_TIMEOUT_MS = 10_000;
// A publisher that connected but never got its ID and token. Well inside the
// ticket's 30 s, after which the relay ends the unattached broadcast anyway.
export const CAMERA_ATTACH_TIMEOUT_MS = 15_000;
// The pauses before each new ticket after a publish failed or dropped. The
// first is immediate, and all of them fit the relay's 10 s publisher grace.
export const CAMERA_RETRY_DELAYS_MS: readonly number[] = [0, 1_000, 3_000];
// A publisher that stayed up this long was a working camera: the next drop
// starts the retries over.
export const CAMERA_STABLE_MS = 10_000;
// The roster stopped naming our camera while its publisher is still up (a
// home move the holding pod has not noticed). The relay normally closes the
// publisher itself, and that close says why; this is how long it gets.
export const CAMERA_DELIST_GRACE_MS = 2_000;
// The relay ended the camera (4000) and the room session has not said why
// yet: the control session's own close, or the new home's RoomState, can
// trail the publisher's close. After this long with the same participant
// still joined, nothing is coming.
export const CAMERA_ENDED_WAIT_MS = 5_000;

function captureFailure(e: unknown): CameraFailure {
  const kind: CameraCaptureFailure = e instanceof CameraCaptureError ? e.kind : 'failed';
  switch (kind) {
    case 'denied':
      return 'denied';
    case 'no-device':
      return 'no-device';
    case 'in-use':
      return 'in-use';
    case 'unsupported':
      return 'no-capture';
    default:
      return 'capture';
  }
}

function rejectionFailure(reason: number): CameraFailure {
  switch (reason) {
    case ROOM_REJECT_UNSUPPORTED:
      return 'unsupported';
    case ROOM_REJECT_FORBIDDEN:
      return 'forbidden';
    case ROOM_REJECT_LIMIT:
      return 'limit';
    default:
      return 'unavailable';
  }
}

export class CameraController {
  private readonly deps: CameraControllerDeps;
  private view: CameraViewState;
  private disposed = false;

  // The user's intent. Everything automatic (a new ticket after a drop, a new
  // camera after a reconnect) happens only while it is set.
  private wantOn = false;
  // Bumped whenever the camera is turned on, off or torn down: an await that
  // resumes under another value abandons what it opened.
  private gen = 0;
  // The camera to open: the remembered or chosen one.
  private choice: CameraChoice;

  private capture: CameraCaptureLike | null = null;
  // Bumped per capture opened, so a swap that was overtaken stops its stream.
  private captureSeq = 0;

  private publisher: CameraPublisherLike | null = null;
  private nonce: Uint8Array | null = null;
  // The ID our CameraAttach named, while that publisher is up.
  private attachedId: string | null = null;
  // The roster has named attachedId for us at least once.
  private listed = false;

  // A ticket is needed and could not be asked for yet (no joined session).
  private ticketWanted = false;
  // A CameraStart is out and unanswered.
  private ticketPending = false;
  // The participant a CameraStart was last sent as: turnOff owes that one a
  // CameraStop, and a different one in the room means we are somebody new.
  private startedAs: { connection: number; yourId: number } | null = null;
  // room.states when the camera was last asked for or attached: a RoomState
  // after that, on the same connection, is a resync.
  private statesAtStart = 0;
  // The relay ended the camera (4000) and the room has not said why yet.
  private endedWait = false;
  // Failed or dropped publishes since the last stable one.
  private attempts = 0;

  private ticketTimer: ReturnType<typeof setTimeout> | null = null;
  private attachTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private stableTimer: ReturnType<typeof setTimeout> | null = null;
  private delistTimer: ReturnType<typeof setTimeout> | null = null;
  private endedTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: CameraControllerDeps, initial: CameraChoice = {}) {
    this.deps = deps;
    this.choice = initial;
    this.view = { ...INITIAL_CAMERA_STATE, deviceId: initial.deviceId ?? null };
    this.refreshDevices();
  }

  getState(): CameraViewState {
    return this.view;
  }

  // ---- The user's actions --------------------------------------------------

  // Turns the camera on. Does nothing where it cannot be (no joined room with
  // cameras) or already is.
  async turnOn(): Promise<void> {
    if (this.disposed || this.wantOn) return;
    const room = this.deps.room();
    if (room.status !== 'joined' || !room.capable) return;
    this.wantOn = true;
    const gen = ++this.gen;
    this.attempts = 0;
    this.set({ state: 'starting', reason: null });
    if (!(await this.openCapture(gen, this.choice))) return;
    this.requestTicket();
  }

  // Turns it off, or dismisses a failure. The publisher closes with 4014 and
  // the relay is told to take the camera off the roster.
  turnOff(): void {
    if (this.disposed) return;
    this.wantOn = false;
    this.gen++;
    this.teardown(true);
    this.set({ state: 'off', reason: null });
  }

  // Picks a camera by deviceId. With the camera on, the track is swapped
  // inside the one publisher session: same broadcast ID, same roster entry.
  selectDevice(deviceId: string): void {
    this.swapTo({ deviceId });
  }

  // Front ⇄ back on a phone. Nothing to switch where the open camera does not
  // say which way it faces.
  switchFacing(): void {
    const facing = this.view.facing;
    if (facing === null) return;
    this.swapTo({ facing: facing === 'user' ? 'environment' : 'user' });
  }

  refreshDevices(): void {
    void this.deps.listCameras().then((devices) => {
      if (!this.disposed) this.set({ devices });
    });
  }

  // The room view is going away: release everything. The control session
  // goes with it, which ends the camera on the relay (D6); the 4014 only
  // makes it immediate.
  dispose(): void {
    if (this.disposed) return;
    this.wantOn = false;
    this.gen++;
    this.teardown(false);
    this.disposed = true;
  }

  // ---- Capture -------------------------------------------------------------

  // Opens the camera and starts its frames toward whichever publisher is up.
  // False when it failed (the failure is already published) or was overtaken.
  private async openCapture(gen: number, choice: CameraChoice): Promise<boolean> {
    const seq = ++this.captureSeq;
    const stale = () => this.disposed || gen !== this.gen || seq !== this.captureSeq;
    let capture: CameraCaptureLike;
    try {
      capture = await this.deps.openCamera(choice);
    } catch (e) {
      if (stale()) return false;
      // The remembered camera is gone (unplugged since): the default one.
      if (choice.deviceId && captureFailure(e) === 'no-device') {
        this.deps.forgetDevice?.();
        this.choice = {};
        return this.openCapture(gen, {});
      }
      log.info('camera could not be opened:', e);
      this.fail(captureFailure(e));
      return false;
    }
    if (stale()) {
      capture.stop();
      return false;
    }
    this.capture = capture;
    capture.onEnded(() => {
      // Unplugged, or the permission was revoked while on.
      if (this.capture === capture) this.fail('no-device');
    });
    try {
      await capture.startFrames((frame) => {
        const publisher = this.publisher;
        if (publisher && this.capture === capture) publisher.pushFrame(frame);
        else frame.close();
      });
    } catch (e) {
      if (this.capture !== capture) return false;
      log.info('camera frames could not start:', e);
      this.fail('capture');
      return false;
    }
    if (this.capture !== capture) return false;
    this.set({ localStream: capture.stream, deviceId: capture.deviceId, facing: capture.facing });
    // The permission is held now, so the list has its labels.
    this.refreshDevices();
    return true;
  }

  private swapTo(choice: CameraChoice): void {
    if (this.disposed) return;
    this.choice = choice;
    if (choice.deviceId) this.set({ deviceId: choice.deviceId });
    const old = this.capture;
    if (!old) return; // off, or still opening: the next start uses the choice
    // The old track stops first: a phone cannot hold both cameras open.
    this.capture = null;
    old.stop();
    this.set({ localStream: null });
    void this.openCapture(this.gen, choice);
  }

  // ---- Ticket, publish, attach ---------------------------------------------

  private requestTicket(): void {
    if (this.disposed || !this.wantOn) return;
    this.clearTimer('retry');
    const room = this.deps.room();
    if (room.status !== 'joined' || !this.deps.sendStart()) {
      // Asked for again when the room session is back (onRoomChange).
      this.ticketWanted = true;
      return;
    }
    this.ticketWanted = false;
    this.ticketPending = true;
    this.startedAs = { connection: room.connection, yourId: room.yourId };
    this.statesAtStart = room.states;
    this.ticketTimer = setTimeout(() => {
      this.ticketTimer = null;
      this.ticketPending = false;
      this.attemptFailed('no answer to CameraStart');
    }, CAMERA_TICKET_TIMEOUT_MS);
  }

  // The room session's CameraTicket.
  onTicket(nonce: Uint8Array, ticket: Uint8Array): void {
    if (this.disposed || !this.wantOn || !this.ticketPending) return;
    this.ticketPending = false;
    this.clearTimer('ticket');
    this.closePublisher();
    this.nonce = nonce;
    const publisher: CameraPublisherLike = this.deps.createPublisher(bytesToHex(ticket), {
      onMinted: (id, token) => this.handleMinted(publisher, id, token),
      onGone: (gone) => this.handleGone(publisher, gone),
    });
    this.publisher = publisher;
    this.attachTimer = setTimeout(() => {
      this.attachTimer = null;
      this.attemptFailed('the relay minted no camera broadcast');
    }, CAMERA_ATTACH_TIMEOUT_MS);
    publisher.start().catch((e: unknown) => {
      if (this.publisher !== publisher) return;
      this.attemptFailed(e instanceof Error ? e.message : String(e));
    });
  }

  private handleMinted(publisher: CameraPublisherLike, broadcastId: string, resumeTokenHex: string): void {
    if (this.publisher !== publisher || this.nonce === null) return;
    this.clearTimer('attach');
    if (!this.deps.sendAttach(broadcastId, resumeTokenHex, this.nonce)) {
      // The control session went away under the publish. It ends this camera
      // on the relay; a new one starts when the room session is back.
      this.closePublisher();
      this.ticketWanted = true;
      this.set({ state: 'starting' });
      return;
    }
    this.attachedId = broadcastId;
    this.listed = false;
    this.statesAtStart = this.deps.room().states;
    this.stableTimer = setTimeout(() => {
      this.stableTimer = null;
      this.attempts = 0;
    }, CAMERA_STABLE_MS);
    this.set({ state: 'on', reason: null });
  }

  private handleGone(publisher: CameraPublisherLike, gone: CameraPublisherGone): void {
    if (this.publisher !== publisher) return;
    // The roster had already stopped naming this camera.
    const delisted = this.delistTimer !== null;
    // The publisher already released its own session and encoder.
    this.publisher = null;
    this.forgetPublisher();
    if (gone.kind === 'encoder') {
      this.fail('encoder');
      return;
    }
    if (gone.cause === 'ended') {
      this.relayEnded(delisted);
      return;
    }
    if (gone.cause === 'moderated') {
      // docs/93 §5.2 step 7: no new ticket after the moderation notice. The
      // relay removed the roster entry itself, so no CameraStop either.
      log.info('camera ended by an operator.');
      this.wantOn = false;
      this.gen++;
      this.startedAs = null;
      this.teardown(false);
      this.set({ state: 'ended', reason: 'moderated' });
      return;
    }
    this.attemptFailed(gone.reason);
  }

  // The relay ended the camera (4000). Never a new ticket for the close
  // itself: only when the room session has already shown, or shows within
  // CAMERA_ENDED_WAIT_MS, that there is somebody new to be (onRoomChange).
  private relayEnded(delisted: boolean): void {
    if (this.disposed || !this.wantOn) return;
    log.info('camera ended by the relay.');
    const room = this.deps.room();
    if (
      room.status === 'joined' &&
      room.capable &&
      this.sameParticipant(room) &&
      (delisted || room.states !== this.statesAtStart)
    ) {
      // The resync, or the roster without this camera, came first.
      this.restartAfterEnd();
      return;
    }
    this.endedWait = true;
    this.set({ state: 'starting', reason: null });
    this.endedTimer = setTimeout(() => {
      this.endedTimer = null;
      // A control session that is reconnecting has its own bound, and comes
      // back as a new participant (onRoomChange) or not at all ('gone').
      if (this.deps.room().status === 'joined') this.failRelayEnded();
    }, CAMERA_ENDED_WAIT_MS);
  }

  // A new camera after the relay ended the last one. Counted like a drop, so
  // a relay that ends every new camera is not followed forever.
  private restartAfterEnd(): void {
    this.attempts++;
    if (this.attempts > CAMERA_RETRY_DELAYS_MS.length) {
      this.failRelayEnded();
      return;
    }
    this.restartAsNew('the relay ended it and the room resynced', true);
  }

  private failRelayEnded(): void {
    // The relay removed the roster entry itself: no CameraStop is owed.
    this.startedAs = null;
    this.fail('relay-ended');
  }

  private sameParticipant(room: CameraRoomInfo): boolean {
    const as = this.startedAs;
    return as !== null && as.connection === room.connection && as.yourId === room.yourId;
  }

  // A CommandRejected for CameraStart or CameraAttach.
  onRejected(command: number, reason: number, message: string): void {
    if (this.disposed || !this.wantOn) return;
    if (command === ROOM_COMMAND_CAMERA_START) {
      if (!this.ticketPending) return;
      this.ticketPending = false;
      this.clearTimer('ticket');
      log.info(`CameraStart rejected (${reason}): ${message}`);
      // Nothing is on the roster and no ticket is out: no CameraStop is owed.
      this.startedAs = null;
      this.fail(rejectionFailure(reason));
      return;
    }
    if (command === ROOM_COMMAND_CAMERA_ATTACH && this.publisher) {
      log.info(`CameraAttach rejected (${reason}): ${message}`);
      const failure = rejectionFailure(reason);
      if (failure === 'unavailable') this.attemptFailed('CameraAttach rejected');
      else this.fail(failure);
    }
  }

  // One publish attempt did not work, or a working publisher dropped: close
  // what is left of it and ask for a new ticket, a bounded number of times.
  private attemptFailed(reason: string): void {
    if (this.disposed || !this.wantOn) return;
    this.ticketPending = false;
    this.clearTimer('ticket');
    this.closePublisher();
    this.attempts++;
    if (this.attempts > CAMERA_RETRY_DELAYS_MS.length) {
      log.info(`camera gave up after ${this.attempts - 1} new tickets: ${reason}`);
      this.fail('lost');
      return;
    }
    const delayMs = CAMERA_RETRY_DELAYS_MS[this.attempts - 1];
    log.info(`camera publish ended (${reason}); new ticket in ${delayMs} ms.`);
    this.set({ state: 'starting', reason: null });
    if (delayMs === 0) {
      this.requestTicket();
      return;
    }
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.requestTicket();
    }, delayMs);
  }

  // ---- The room session ----------------------------------------------------

  // Called on every change of the room store (status, RoomState, roster).
  onRoomChange(): void {
    if (this.disposed) return;
    const room = this.deps.room();
    if (room.status === 'gone') {
      // The room ended or the session failed: nothing left to send to.
      if (this.wantOn || this.view.state !== 'off') {
        this.wantOn = false;
        this.gen++;
        this.startedAs = null;
        this.teardown(false);
        this.set({ state: 'off', reason: null });
      }
      return;
    }
    if (room.status !== 'joined') return;
    if (!room.capable) {
      // docs/93 D25: the room has no cameras (any more). Close the publisher
      // and ask for nothing: the relay ended the camera and would refuse.
      if (this.wantOn || this.view.state !== 'off') {
        this.wantOn = false;
        this.gen++;
        this.startedAs = null;
        this.teardown(false);
        this.set({ state: 'off', reason: null });
      }
      return;
    }
    if (!this.wantOn) return; // a capability that appears starts nothing
    const as = this.startedAs;
    if (as !== null && (as.connection !== room.connection || as.yourId !== room.yourId)) {
      // A reconnected control session or a new home: a new participant, whose
      // camera the relay never heard of (D6).
      this.restartAsNew('the room session is a new participant');
      return;
    }
    if (this.endedWait) {
      // The relay ended the camera; a RoomState since then is the resync of a
      // home move that kept our participant ID (docs/93 §5.2).
      if (room.states !== this.statesAtStart) this.restartAfterEnd();
      return;
    }
    if (this.ticketWanted) {
      this.requestTicket();
      return;
    }
    if (this.publisher && this.attachedId !== null) {
      if (room.ownCameraId === this.attachedId) {
        this.listed = true;
        this.clearTimer('delist');
      } else if (this.listed && this.delistTimer === null) {
        this.delistTimer = setTimeout(() => {
          this.delistTimer = null;
          this.restartAsNew('the roster dropped this camera');
        }, CAMERA_DELIST_GRACE_MS);
      }
    }
  }

  // Closes the publisher (4014) and starts a new camera from a new ticket.
  private restartAsNew(reason: string, counted = false): void {
    log.info(`camera restarting as a new camera: ${reason}.`);
    this.ticketPending = false;
    this.endedWait = false;
    this.clearTimer('ticket');
    this.clearTimer('retry');
    this.clearTimer('ended');
    this.closePublisher();
    this.startedAs = null;
    if (!counted) this.attempts = 0;
    this.set({ state: 'starting', reason: null });
    // The capture may still be opening (turnOn is mid-flight): it asks for
    // the ticket itself when it is done.
    if (this.capture) this.requestTicket();
  }

  // ---- Endings -------------------------------------------------------------

  private fail(reason: CameraFailure): void {
    this.wantOn = false;
    this.gen++;
    this.teardown(true);
    this.set({ state: 'failed', reason });
  }

  private closePublisher(): void {
    const publisher = this.publisher;
    this.publisher = null;
    this.forgetPublisher();
    // 4014: the relay ends this broadcast now instead of holding it.
    publisher?.close(true);
  }

  private forgetPublisher(): void {
    this.nonce = null;
    this.attachedId = null;
    this.listed = false;
    this.clearTimer('attach');
    this.clearTimer('stable');
    this.clearTimer('delist');
  }

  // Releases everything: timers, the publisher (4014), the camera track.
  // `stop` also takes the camera off the roster, if a CameraStart is owed one.
  private teardown(stop: boolean): void {
    this.clearTimer('ticket');
    this.clearTimer('retry');
    this.clearTimer('ended');
    this.ticketPending = false;
    this.ticketWanted = false;
    this.closePublisher();
    const capture = this.capture;
    this.capture = null;
    this.captureSeq++;
    capture?.stop();
    // A camera the relay ended is off the roster already.
    if (stop && this.startedAs !== null && !this.endedWait) this.deps.sendStop();
    this.endedWait = false;
    this.startedAs = null;
    this.attempts = 0;
    if (this.view.localStream !== null || this.view.facing !== null) this.set({ localStream: null, facing: null });
  }

  private clearTimer(which: 'ticket' | 'attach' | 'retry' | 'stable' | 'delist' | 'ended'): void {
    const key = `${which}Timer` as const;
    const t = this[key];
    if (t !== null) clearTimeout(t);
    this[key] = null;
  }

  private set(patch: Partial<CameraViewState>): void {
    this.view = { ...this.view, ...patch };
    if (!this.disposed) this.deps.onChange(this.view);
  }
}
