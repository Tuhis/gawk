// The room CONTROL session. One WebTransport connection to
// `CONNECT /room/{code}` (or `/room/new` to mint), one bidirectional stream
// carrying length-prefixed wire records: RoomHello out, RoomState / RoomEvent
// in, RoomCommand out. No media ever rides this
// connection — a participant's tiles are ordinary /subscribe sessions
// (viewer-session.ts) that know nothing about rooms.
//
// Reconnect policy (reconnect.ts): 4007 RoomEnded is terminal — the room is
// gone, the participant's media sessions have their own lifecycle — and so,
// since R97, are 4021 RoomRemoved (also after a Removed record, whatever
// close follows: onRemoved) and 4022; a session that ends after a RoomEnding event is
// terminal whatever its code (Chrome never receives the 4007 itself; see
// settle()). A 4002 drain reconnects immediately, an abrupt drop (home-pod
// death, proxy upstream loss) follows the shared ladder, and every reconnect
// re-sends the hello with the remembered nickname and re-attaches
// whatever this session attached, because a reconnected broadcaster must
// re-attach before it can detach again.
//
// Sequence gaps: RoomEvent.seq is monotonic per room; a delta with
// seq > last + 1 means one was missed (a proxy re-establishment, an adoption).
// The session sends Resync and ignores deltas until the next RoomState, which
// the client replaces wholesale — never merges.
//
// The WebTransport API hides HTTP statuses, so a pre-upgrade refusal (404
// unknown code, 403 wrong grant, 429 full, 451 banned) is one opaque
// "handshake failed" to us: surfaced as 'refused', worded "not found or
// refused". Post-upgrade the relay closes with the status as the close code,
// which IS visible and maps to a specific failure.

import { log } from '../lib/logger';
import { DialTimeoutError, bytesToHex, dialWebTransport, hexToBytes, webTransportInit } from './connection';
import { readLocalRelayStreams, type LocalRelayEvent } from './local-relay';
import {
  RECONNECT_MAX_ATTEMPTS,
  isTerminalRoomClose,
  reconnectDelayMs,
  type ReconnectInfo,
} from './reconnect';
import {
  CLOSE_CODE_ROOM_ENDED,
  CLOSE_CODE_ROOM_REMOVED,
  ROOM_CAP_ASK,
  ROOM_CAP_CAMERA,
  ROOM_CAP_VOICE,
  ROOM_COMMAND_ADMIT,
  ROOM_COMMAND_ATTACH,
  ROOM_COMMAND_CLAIM_SHARE,
  ROOM_COMMAND_DECLINE,
  ROOM_COMMAND_REMOVE,
  ROOM_COMMAND_SET_ASK_TO_JOIN,
  ROOM_COMMAND_SHARE_HANDOFF,
  ROOM_COMMAND_CAMERA_ATTACH,
  ROOM_COMMAND_CAMERA_START,
  ROOM_COMMAND_CAMERA_STOP,
  ROOM_COMMAND_CAMERA_WATCH,
  ROOM_COMMAND_DETACH,
  ROOM_COMMAND_END_ROOM,
  ROOM_COMMAND_REPORT,
  ROOM_COMMAND_PRESENT_SECRET,
  ROOM_COMMAND_RESYNC,
  ROOM_COMMAND_SET_NICKNAME,
  ROOM_COMMAND_VOICE_JOIN,
  ROOM_EVENT_COMMAND_REJECTED,
  ROOM_EVENT_ROOM_ENDING,
  ROOM_EVENT_CAMERA_ROSTER_UPDATED,
  ROOM_EVENT_CAMERA_TICKET,
  ROOM_EVENT_CAMERA_VIEW_TICKET,
  ROOM_EVENT_TELEMETRY_HELLO,
  ROOM_EVENT_ASK_TO_JOIN,
  ROOM_EVENT_COMPANION_KEY,
  ROOM_EVENT_KNOCK_ANSWERED,
  ROOM_EVENT_KNOCK_QUEUE,
  ROOM_EVENT_PASS,
  ROOM_EVENT_REMOVED,
  ROOM_EVENT_REPORT_ACK,
  ROOM_EVENT_SHARE_ENDED,
  ROOM_EVENT_SHARE_HANDOFF,
  ROOM_EVENT_STREAM_OWNERS,
  ROOM_ASK_FLAG_ON,
  ROOM_EVENT_VOICE_LISTENING,
  ROOM_EVENT_VOICE_PRIVACY,
  ROOM_EVENT_VOICE_ROSTER_UPDATED,
  ROOM_EVENT_VOICE_TICKET,
  MAX_ROOM_SECRET_LEN,
  ROOM_PROTOCOL_VERSION,
  ROOM_REJECT_BAD_PROOF,
  ROOM_REJECT_FORBIDDEN,
  ROOM_REJECT_UNAVAILABLE,
  ROOM_STATE_FLAG_ATTACH_OK,
  RoomRecordReader,
  RoomUnknownKindError,
  TYPE_ROOM_EVENT,
  TYPE_ROOM_STATE,
  WireError,
  encodeRoomCommand,
  encodeRoomHello,
  encodeRoomRecord,
  parseRoomEvent,
  parseRoomState,
  type RelayIdentityMessage,
  type ReportTarget,
  type RoomCommand,
  type RoomEvent,
  type RoomState,
  type TelemetryHelloMessage,
} from './wire';

// Where the session dials. A mint becomes a join once the first RoomState
// hands back the code and the creator token.
export type RoomTarget =
  | { kind: 'join'; code: string }
  | {
      kind: 'mint';
      broadcastId: string;
      resumeTokenHex: string;
      label: string;
      createSecret?: string;
      // R79 (docs/80 D14, §11.1 C3): the creator asks for voice, `voice=1`
      // on /room/new. A relay without a bridge ignores it.
      voice?: boolean;
      // R89 (docs/93 D25): the creator asks for cameras, `cameras=1` on
      // /room/new. A relay without -room-cameras ignores it; the outcome is
      // the camera bit in the first RoomState's caps.
      cameras?: boolean;
    }
  // R91 (docs/95 D2): a call, `call=1` on /room/new. It needs no broadcast:
  // the relay asks for cameras and voice itself, and this session is the
  // creator and the first participant. `publishSecret` is the relay's
  // -publish-secret where it has one (`secret=`, D3 b), `createSecret` its
  // -room-create-secret (`create=`).
  //
  // R97 (docs/100 D1, §5.1): `ask` mints a call that asks before people join,
  // `ask=1`. An older relay ignores it; the first RoomState's caps and the
  // AskToJoin event say what the relay made (D15).
  | { kind: 'call'; publishSecret?: string; createSecret?: string; ask?: boolean };

// The grant presented on join: a creator token (dynamic rooms), an attach
// secret (static rooms) or, R97 (docs/100 D4), an Ask to join pass, hex.
// Shape shared with features/room/grantHandoff.ts.
export type RoomSessionGrant =
  | { kind: 'creator'; tokenHex: string }
  | { kind: 'attach'; secret: string }
  | { kind: 'pass'; passHex: string };

export interface RoomSessionOptions {
  serverUrl: string;
  // One or more comma-separated pinned hashes (ConnectOptions.certHashHex).
  certHashHex?: string;
  // R74: a pinned relay's hash list, merged with certHashHex.
  certHashes?: string[];
  target: RoomTarget;
  nickname: string;
  clientKind: number; // ROOM_CLIENT_*
  grant?: RoomSessionGrant | null;
  // R74 (docs/76 item 43.7): this client follows a LocalRelayOffer; `lr=1`.
  followOffers?: boolean;
  // R74 (docs/76 item 34): the broadcaster's own session to its party wall,
  // proving the broadcast is its own with the resume token (the mint's
  // `broadcast` + `resume` pair) so the PoP can vouch for its Hide or Show.
  proof?: { broadcastId: string; resumeTokenHex: string };
  // R79 (docs/80 §11.1 C2): this client can take part in room voice, so its
  // RoomHello asks for ROOM_CAP_VOICE and the relay sends it the voice roster.
  wantVoice?: boolean;
  // R89 (docs/93 D3): this client can show and send room cameras, so its
  // RoomHello asks for ROOM_CAP_CAMERA — unless this page already learned
  // that the relay refuses a hello with the bit (relayRefusesCameraHello).
  wantCamera?: boolean;
  // R97 (docs/100 D11): this client understands Ask to join, so its RoomHello
  // asks for ROOM_CAP_ASK and the relay sends it the admission events. A
  // relay older than R97 refuses a hello with the bit: the session retries
  // once without it, as for the camera bit (relayRefusesAskHello).
  wantAsk?: boolean;
}

// ---- The camera bit and relays older than R89 (docs/93 D3 b) ---------------
//
// ROOM_CAP_CAMERA is new to every parser shipped before R89, so such a relay
// closes the control session on a hello that carries it ("malformed
// RoomHello", code 400 — which Chrome cannot read, docs/gotchas.md). A
// connect whose hello carried the bit and ended before any RoomState
// therefore dials ONCE more without it. If that dial is refused too, the
// failure was something else and is reported as it is. If it is answered,
// the session goes on without cameras, and what the page remembers depends on
// how sure the refusal was:
//   - a readable 400 is the old relay's answer: the relay is remembered as
//     having no cameras for the life of the page;
//   - an unexplained close (no code) can be a transient drop, so it counts
//     once, and the next connect (a reconnect, or a new room session) offers
//     the bit again. Only the second such refusal is remembered.
// A relay that ever answered a hello with the bit is never retried this way.
const CAMERA_HELLO_REFUSALS_TO_REMEMBER = 2;
const cameraHelloRefusals = new Map<string, number>();
const cameraHelloAccepted = new Set<string>();

function relayKey(serverUrl: string): string {
  return serverUrl.replace(/\/+$/, '');
}

// True once the relay refused the camera bit for certain (a 400), or twice
// without a code, where the same hello without it was answered: every later
// connect on this page leaves the bit out.
export function relayRefusesCameraHello(serverUrl: string): boolean {
  return (cameraHelloRefusals.get(relayKey(serverUrl)) ?? 0) >= CAMERA_HELLO_REFUSALS_TO_REMEMBER;
}

export function resetCameraHelloMemoryForTest(): void {
  cameraHelloRefusals.clear();
  cameraHelloAccepted.clear();
  askHelloRefusals.clear();
  askHelloAccepted.clear();
}

// R97 (docs/100 D11): the Ask to join bit, by the camera bit's rules. A relay
// older than R97 closes the session on a hello carrying ROOM_CAP_ASK; the
// session dials once more without it, and what the page remembers follows
// the same two kinds of certainty.
const askHelloRefusals = new Map<string, number>();
const askHelloAccepted = new Set<string>();

export function relayRefusesAskHello(serverUrl: string): boolean {
  return (askHelloRefusals.get(relayKey(serverUrl)) ?? 0) >= CAMERA_HELLO_REFUSALS_TO_REMEMBER;
}

// How a session failed for good. Structural, never sniffed from messages.
// - 'refused': the first dial never completed — the relay answered a status
//   the browser hides (unknown code, wrong grant, full, banned, rooms off).
// - 'unreachable': the first dial was never answered at all, through every
//   retry dialWebTransport makes (DIAL_TIMEOUT_MS).
// - 'notFound' / 'full' / 'forbidden': the relay upgraded and then closed
//   with the status as the close code before sending any RoomState.
// - 'lost': the reconnect budget ran out.
export type RoomFailureKind = 'refused' | 'unreachable' | 'notFound' | 'full' | 'forbidden' | 'lost';

export class RoomConnectError extends Error {
  readonly kind: RoomFailureKind;
  readonly closeCode: number | null;
  constructor(kind: RoomFailureKind, message: string, closeCode: number | null = null) {
    super(message);
    this.name = 'RoomConnectError';
    this.kind = kind;
    this.closeCode = closeCode;
  }
}

export interface RoomSessionCallbacks {
  // The hello is on its way; a RoomState follows (or a refusal close).
  onConnected: () => void;
  // A full snapshot — replace, never merge.
  onState: (state: RoomState) => void;
  // One delta, already sequence-checked — and the out-of-sequence ones
  // (CommandRejected, the R79 VoiceRosterUpdated) as they come.
  onEvent: (ev: RoomEvent) => void;
  // R79: the answer to sendVoiceJoin() (docs/80 D5). Out of sequence; never
  // through onEvent.
  onVoiceTicket?: (url: string, ticket: Uint8Array) => void;
  // R89: the answer to sendCameraStart() (docs/93 D7): the publish ticket and
  // the nonce CameraAttach returns. Out of sequence; never through onEvent.
  onCameraTicket?: (nonce: Uint8Array, ticket: Uint8Array) => void;
  // R89: the answer to sendCameraWatch() (docs/93 D22): the room's view
  // ticket and how long it stays valid, counted from now.
  onCameraViewTicket?: (ttlMillis: number, ticket: Uint8Array) => void;
  // R97 (docs/100 §5.5): this participant's Ask to join pass, for a reload.
  // A credential: stash it as a grant, never log it or put it in a store.
  // The session itself already presents it on its own reconnects.
  onPass?: (pass: Uint8Array) => void;
  // R97 (docs/100 D18): the answer to sendShareHandoff(): the desktop app's
  // one-time share ticket (a credential that goes in the gawk:// link only)
  // and the claim key the page keeps for a reload (D23).
  onShareHandoff?: (ticket: Uint8Array, claimKey: Uint8Array) => void;
  // R97 (docs/100 D13): a keeper removed this participant (RoomEvent Removed,
  // then 4021). Terminal, never after onEnded or onError.
  onRemoved?: () => void;
  // R93 (docs/97 D8, D9): this connection's call session identity, once per
  // join, in a room with cameras when the fleet collects telemetry. The
  // token is a bearer credential: hand it to a collector, never to a store.
  // Out of sequence; never through onEvent.
  onTelemetryHello?: (hello: TelemetryHelloMessage, url: string) => void;
  onReconnecting: (info: ReconnectInfo) => void;
  // 4007: the room ended. `reason` is the ROOM_END_REASON_* the preceding
  // RoomEnding event carried, or null when the close arrived without one.
  onEnded: (reason: number | null) => void;
  // Terminal failure (never after onEnded).
  onError: (err: RoomConnectError) => void;
  // R74: a PoP's LocalRelayInfo (0x18) or home's LocalRelayOffer (0x19),
  // from each (re)connect's session.
  onLocalRelay?: (ev: LocalRelayEvent) => void;
  // R100 (docs/103 D3): the relay's RelayIdentity, sent on its own uni
  // stream at the start of each (re)connect's session when the relay takes
  // reports or advertises terms. None arrives otherwise.
  onRelayIdentity?: (identity: RelayIdentityMessage) => void;
  // R100 (docs/103 D4): the relay received the report sendReport() sent
  // with this ID. Out of sequence; never through onEvent.
  onReportAck?: (reportId: number) => void;
  // The relay took a secret presentSecret() sent, perhaps after its caller
  // stopped waiting: the grant of this session and its reconnects.
  onSecretAccepted?: (secret: string) => void;
}

// Post-upgrade close codes the relay uses for join failures:
// the HTTP status it would have answered had the failure been pre-upgrade.
const CLOSE_BAD_REQUEST = 400;
const CLOSE_NOT_FOUND = 404;
const CLOSE_FORBIDDEN = 403;
const CLOSE_FULL = 429;

// The read loop and wt.closed settle in unspecified order; only wt.closed
// carries the close code. The loop's end waits this long for the code before
// acting without one.
const CLOSE_INFO_GRACE_MS = 250;

export const REFUSED_MESSAGE = 'Room not found or refused';
export const UNREACHABLE_MESSAGE = 'The server did not answer';

function failureForClose(code: number | null): RoomConnectError {
  switch (code) {
    case CLOSE_NOT_FOUND:
      return new RoomConnectError('notFound', 'No room with this code', code);
    case CLOSE_FULL:
      return new RoomConnectError('full', 'The room is full', code);
    case CLOSE_FORBIDDEN:
      return new RoomConnectError('forbidden', 'The room refused this key', code);
    default:
      return new RoomConnectError('refused', REFUSED_MESSAGE, code);
  }
}

// The relay's answer to a secret presented inside the room.
// - 'ok': the grant is ours, in this session and its reconnects.
// - 'wrong': it is not the room's.
// - 'unavailable': no answer, or the relay could not check it.
// - 'dial': this session can't be asked (an older relay, too many tries, a
//   secret too long for the command); a join with it can.
// - 'closed': no secret will do, the room is a party wall (docs/76 item 33).
export type SecretAnswer = 'ok' | 'wrong' | 'unavailable' | 'dial' | 'closed';

const SECRET_ANSWER_TIMEOUT_MS = 10_000;

interface Attempt {
  wt: WebTransport;
  writer: WritableStreamDefaultWriter<Uint8Array>;
  gotState: boolean;
  settled: boolean;
  // This attempt's hello carried ROOM_CAP_CAMERA.
  sentCamera: boolean;
  // …and ROOM_CAP_ASK (R97).
  sentAsk: boolean;
}

export class RoomSession {
  private readonly opts: RoomSessionOptions;
  private readonly cb: RoomSessionCallbacks;
  private target: RoomTarget;
  private grant: RoomSessionGrant | null;
  private nickname: string;
  private attempt: Attempt | null = null;
  // The dial in flight, if any: stop() aborts it so a pending handshake is
  // closed rather than left to open after the session was abandoned.
  private dialAbort: AbortController | null = null;
  private stopped = false;
  private everJoined = false;
  private attemptNo = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSeq = 0;
  private resyncing = false;
  private endingReason: number | null = null;
  private lastReason = '';
  private writeChain: Promise<void> = Promise.resolve();
  // The secrets the relay has yet to answer, oldest first (presentSecret).
  // Answers carry no ID and come in order, so one whose caller gave up stays
  // until its own arrives.
  private secretTries: { secret: string; answer: (answer: SecretAnswer) => void }[] = [];
  // The last snapshot had ATTACH_OK.
  private attachGranted = false;
  // Re-sent on every (re)connect after the hello: the relay only lets the
  // session that attached (in THIS connection) detach again.
  private autoAttach: { broadcastId: string; resumeTokenHex: string; label: string } | null = null;
  // docs/93 D3 b: a hello with the camera bit was refused, and the next dial
  // goes without it. Cleared when that dial is answered, so the connect after
  // it offers the bit again unless the relay is now remembered.
  private cameraRetried = false;
  // The close code that refusal came with (400, or null when unreadable).
  private cameraRefusedCode: number | null = null;
  // R97: the same pair for the Ask to join bit.
  private askRetried = false;
  private askRefusedCode: number | null = null;
  // R97 (docs/100 D13): a RoomEvent Removed arrived; whatever ends the
  // session after it is the removal, whatever its code.
  private removed = false;

  constructor(opts: RoomSessionOptions, cb: RoomSessionCallbacks) {
    this.opts = opts;
    this.cb = cb;
    this.target = opts.target;
    this.grant = opts.grant ?? null;
    this.nickname = opts.nickname;
  }

  // The code this session is joined to — known from the start for a join,
  // from the first RoomState for a mint.
  get code(): string | null {
    return this.target.kind === 'join' ? this.target.code : null;
  }

  // Rejects with a RoomConnectError when the first dial fails; later failures
  // arrive through the callbacks.
  async start(): Promise<void> {
    if (this.stopped) throw new Error('room session already stopped');
    try {
      await this.dial();
    } catch (e) {
      const err = e instanceof RoomConnectError ? e : new RoomConnectError('refused', REFUSED_MESSAGE);
      throw err;
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.dialAbort?.abort();
    this.dropSecretTries();
    this.closeAttempt();
  }

  // ---- Commands ------------------------------------------------------------

  attach(broadcastId: string, resumeTokenHex: string, label: string): void {
    this.autoAttach = { broadcastId, resumeTokenHex, label };
    this.send({
      kind: ROOM_COMMAND_ATTACH,
      broadcastId,
      resumeToken: hexToBytes(resumeTokenHex),
      label,
    });
  }

  detach(broadcastId: string): void {
    if (this.autoAttach?.broadcastId === broadcastId) this.autoAttach = null;
    this.send({ kind: ROOM_COMMAND_DETACH, broadcastId });
  }

  setNickname(nickname: string): void {
    // Remembered so a reconnect's hello carries it (the relay assigns ids per
    // connection; the nickname is the one thing that makes it the same person).
    this.nickname = nickname;
    this.send({ kind: ROOM_COMMAND_SET_NICKNAME, nickname });
  }

  endRoom(): void {
    this.send({ kind: ROOM_COMMAND_END_ROOM });
  }

  resync(): void {
    this.resyncing = true;
    this.send({ kind: ROOM_COMMAND_RESYNC });
  }

  // R79: asks the home for a voice ticket (answered by onVoiceTicket, or a
  // CommandRejected for ROOM_COMMAND_VOICE_JOIN). Not remembered across a
  // reconnect: a reconnected room session is a new participant, and the voice
  // client asks again once it is back (docs/80 §11.1 C4). False when there is
  // no connected session to send it on.
  sendVoiceJoin(): boolean {
    const a = this.attempt;
    if (!a || a.settled || !a.gotState) return false;
    this.send({ kind: ROOM_COMMAND_VOICE_JOIN });
    return true;
  }

  // R89 (docs/93 D7): asks the home for a camera publish ticket, answered by
  // onCameraTicket or a CommandRejected for ROOM_COMMAND_CAMERA_START. Like
  // every camera command it is never remembered across a reconnect: a
  // reconnected session is a new participant with no camera. False when
  // there is no joined session to send it on.
  sendCameraStart(): boolean {
    return this.sendJoined({ kind: ROOM_COMMAND_CAMERA_START });
  }

  // Puts the camera broadcast the ticket allowed on the roster.
  sendCameraAttach(broadcastId: string, resumeTokenHex: string, nonce: Uint8Array): boolean {
    return this.sendJoined({
      kind: ROOM_COMMAND_CAMERA_ATTACH,
      broadcastId,
      resumeToken: hexToBytes(resumeTokenHex),
      cameraNonce: nonce,
    });
  }

  sendCameraStop(): boolean {
    return this.sendJoined({ kind: ROOM_COMMAND_CAMERA_STOP });
  }

  // R89 (docs/93 D22): asks for the room's view ticket (onCameraViewTicket).
  sendCameraWatch(): boolean {
    return this.sendJoined({ kind: ROOM_COMMAND_CAMERA_WATCH });
  }

  // ---- R97 Ask to join (docs/100 D12) and the desktop share (D18, D23) ----
  // Never remembered across a reconnect. False when no joined session can
  // carry them now.

  // Lets one knock in, or 0 for everyone waiting.
  sendAdmit(knockId: number): boolean {
    return this.sendJoined({ kind: ROOM_COMMAND_ADMIT, knockId });
  }

  sendDecline(knockId: number): boolean {
    return this.sendJoined({ kind: ROOM_COMMAND_DECLINE, knockId });
  }

  // A keeper's switch (D26). Anyone else is Forbidden.
  sendSetAskToJoin(on: boolean): boolean {
    return this.sendJoined({ kind: ROOM_COMMAND_SET_ASK_TO_JOIN, askFlags: on ? ROOM_ASK_FLAG_ON : 0 });
  }

  sendRemove(participantId: number): boolean {
    return this.sendJoined({ kind: ROOM_COMMAND_REMOVE, participantId });
  }

  // Asks for a desktop share ticket (onShareHandoff).
  sendShareHandoff(): boolean {
    return this.sendJoined({ kind: ROOM_COMMAND_SHARE_HANDOFF });
  }

  // Takes a desktop share back after a reload (D23).
  sendClaimShare(claimKey: Uint8Array): boolean {
    return this.sendJoined({ kind: ROOM_COMMAND_CLAIM_SHARE, claimKey });
  }

  // R100 (docs/103 D4): a report about a stream, a person or a native
  // Mumble user, answered by onReportAck with the same ID, or by a
  // CommandRejected (Unsupported on a relay without -reports). Never
  // re-sent after a reconnect.
  sendReport(reportId: number, category: number, target: ReportTarget, note: string): boolean {
    return this.sendJoined({ kind: ROOM_COMMAND_REPORT, reportId, category, target, note });
  }

  // Presents a static room's attach secret without a rejoin (docs/44 §4.8).
  // The wait ends after SECRET_ANSWER_TIMEOUT_MS, but a yes that comes later
  // still counts (onSecretAccepted): the relay has given the grant.
  presentSecret(secret: string): Promise<SecretAnswer> {
    if (secret === '' || new TextEncoder().encode(secret).length > MAX_ROOM_SECRET_LEN) return Promise.resolve('dial');
    return new Promise((resolve) => {
      if (!this.sendJoined({ kind: ROOM_COMMAND_PRESENT_SECRET, secret })) {
        resolve('unavailable');
        return;
      }
      const timer = setTimeout(() => resolve('unavailable'), SECRET_ANSWER_TIMEOUT_MS);
      this.secretTries.push({
        secret,
        answer: (answer) => {
          clearTimeout(timer);
          resolve(answer);
        },
      });
    });
  }

  private dropSecretTries(): void {
    for (const t of this.secretTries.splice(0)) t.answer('unavailable');
  }

  private sendJoined(cmd: RoomCommand): boolean {
    const a = this.attempt;
    if (!a || a.settled || !a.gotState) return false;
    this.send(cmd);
    return true;
  }

  // ---- Dialing -------------------------------------------------------------

  private url(): string {
    const base = this.opts.serverUrl.replace(/\/+$/, '');
    const params = new URLSearchParams();
    if (this.nickname !== '') params.set('name', this.nickname);
    if (this.opts.followOffers) params.set('lr', '1');
    if (this.target.kind === 'call') {
      params.set('call', '1');
      if (this.target.ask) params.set('ask', '1');
      if (this.target.publishSecret) params.set('secret', this.target.publishSecret);
      if (this.target.createSecret) params.set('create', this.target.createSecret);
      return `${base}/room/new?${params.toString()}`;
    }
    if (this.target.kind === 'mint') {
      params.set('broadcast', this.target.broadcastId);
      params.set('resume', this.target.resumeTokenHex);
      params.set('label', this.target.label);
      if (this.target.createSecret) params.set('create', this.target.createSecret);
      if (this.target.voice) params.set('voice', '1');
      if (this.target.cameras) params.set('cameras', '1');
      return `${base}/room/new?${params.toString()}`;
    }
    if (this.grant?.kind === 'creator') params.set('creator', this.grant.tokenHex);
    if (this.grant?.kind === 'attach') params.set('attach', this.grant.secret);
    if (this.grant?.kind === 'pass') params.set('pass', this.grant.passHex);
    if (this.opts.proof) {
      params.set('broadcast', this.opts.proof.broadcastId);
      params.set('resume', this.opts.proof.resumeTokenHex);
    }
    const q = params.toString();
    return `${base}/room/${encodeURIComponent(this.target.code)}${q === '' ? '' : `?${q}`}`;
  }

  private async dial(): Promise<void> {
    const dialAbort = new AbortController();
    this.dialAbort = dialAbort;
    let wt: WebTransport;
    try {
      wt = await dialWebTransport(this.url(), webTransportInit({ certHashHex: this.opts.certHashHex, certHashes: this.opts.certHashes }), dialAbort.signal);
    } catch (e) {
      if (this.stopped) return; // stop() aborted the dial
      const msg = e instanceof Error ? e.message : String(e);
      log.info(`room dial failed: ${msg}`);
      if (e instanceof DialTimeoutError) throw new RoomConnectError('unreachable', UNREACHABLE_MESSAGE);
      // Pre-upgrade refusal or an unreachable relay — the status is hidden.
      throw new RoomConnectError('refused', REFUSED_MESSAGE);
    } finally {
      if (this.dialAbort === dialAbort) this.dialAbort = null;
    }
    // Capture the close info from the one signal that carries it, whichever
    // order it settles in relative to the read loop.
    const closeInfo: Promise<{ code: number | null; reason: string }> = wt.closed.then(
      (info) => ({
        code: typeof info?.closeCode === 'number' ? info.closeCode : null,
        reason: info?.reason ?? 'session closed',
      }),
      (err: unknown) => {
        const e = err as { closeCode?: number; reason?: string; message?: string } | null;
        return {
          code: typeof e?.closeCode === 'number' ? e.closeCode : null,
          reason: e?.reason || e?.message || 'session lost',
        };
      },
    );
    if (this.stopped) {
      try {
        wt.close();
      } catch {
        // already gone
      }
      return;
    }
    let stream: WebTransportBidirectionalStream;
    try {
      stream = await wt.createBidirectionalStream();
    } catch (e) {
      try {
        wt.close();
      } catch {
        // already gone
      }
      throw new RoomConnectError('refused', e instanceof Error ? e.message : String(e));
    }
    if (this.stopped) {
      try {
        wt.close();
      } catch {
        // already gone
      }
      return;
    }
    const sentCamera =
      this.opts.wantCamera === true && !this.cameraRetried && !relayRefusesCameraHello(this.opts.serverUrl);
    const sentAsk = this.opts.wantAsk === true && !this.askRetried && !relayRefusesAskHello(this.opts.serverUrl);
    const attempt: Attempt = {
      wt,
      writer: stream.writable.getWriter() as WritableStreamDefaultWriter<Uint8Array>,
      gotState: false,
      settled: false,
      sentCamera,
      sentAsk,
    };
    this.attempt = attempt;
    this.writeChain = Promise.resolve();
    this.resyncing = false;
    this.write(
      encodeRoomHello({
        protocol: ROOM_PROTOCOL_VERSION,
        clientKind: this.opts.clientKind,
        wantCaps:
          (this.opts.wantVoice ? ROOM_CAP_VOICE : 0) | (sentCamera ? ROOM_CAP_CAMERA : 0) | (sentAsk ? ROOM_CAP_ASK : 0),
        nickname: this.nickname,
      }),
    );
    if (this.autoAttach) {
      const a = this.autoAttach;
      this.send({
        kind: ROOM_COMMAND_ATTACH,
        broadcastId: a.broadcastId,
        resumeToken: hexToBytes(a.resumeTokenHex),
        label: a.label,
      });
    }
    this.cb.onConnected();
    if (this.cb.onLocalRelay || this.cb.onRelayIdentity) {
      const current = () => this.attempt === attempt && !this.stopped;
      void readLocalRelayStreams(
        wt,
        this.cb.onLocalRelay
          ? (ev) => {
              if (current()) this.cb.onLocalRelay?.(ev);
            }
          : null,
        undefined,
        (identity) => {
          if (current()) this.cb.onRelayIdentity?.(identity);
        },
      );
    }
    void this.readLoop(attempt, stream.readable, closeInfo);
  }

  private async readLoop(
    attempt: Attempt,
    readable: ReadableStream<Uint8Array>,
    closeInfo: Promise<{ code: number | null; reason: string }>,
  ): Promise<void> {
    const reader = readable.getReader();
    const records = new RoomRecordReader();
    let loopError: string | null = null;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.length === 0) continue;
        for (const rec of records.push(value)) this.handleRecord(attempt, rec);
      }
    } catch (e) {
      loopError = e instanceof Error ? e.message : String(e);
    } finally {
      reader.releaseLock();
    }
    if (attempt !== this.attempt || attempt.settled) return;
    // The loop ended: give wt.closed a moment to hand over the close code.
    const info = await Promise.race([
      closeInfo,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), CLOSE_INFO_GRACE_MS)),
    ]);
    this.settle(attempt, info?.code ?? null, info?.reason ?? loopError ?? 'control stream ended');
  }

  private handleRecord(attempt: Attempt, rec: Uint8Array): void {
    if (rec.length < 2) return;
    const type = rec[1];
    try {
      if (type === TYPE_ROOM_STATE) {
        const state = parseRoomState(rec);
        attempt.gotState = true;
        // docs/93 D3 b: what this relay does with the camera bit is now known.
        const relay = relayKey(this.opts.serverUrl);
        if (attempt.sentCamera) {
          cameraHelloAccepted.add(relay);
          cameraHelloRefusals.delete(relay);
        } else if (this.cameraRetried && !cameraHelloAccepted.has(relay)) {
          // With the bit refused, without it answered. A readable 400 is
          // certain; an unexplained close has to happen twice.
          const n =
            this.cameraRefusedCode === CLOSE_BAD_REQUEST
              ? CAMERA_HELLO_REFUSALS_TO_REMEMBER
              : (cameraHelloRefusals.get(relay) ?? 0) + 1;
          cameraHelloRefusals.set(relay, n);
        }
        this.cameraRetried = false;
        // R97: the same bookkeeping for the Ask to join bit.
        if (attempt.sentAsk) {
          askHelloAccepted.add(relay);
          askHelloRefusals.delete(relay);
        } else if (this.askRetried && !askHelloAccepted.has(relay)) {
          const n =
            this.askRefusedCode === CLOSE_BAD_REQUEST
              ? CAMERA_HELLO_REFUSALS_TO_REMEMBER
              : (askHelloRefusals.get(relay) ?? 0) + 1;
          askHelloRefusals.set(relay, n);
        }
        this.askRetried = false;
        this.everJoined = true;
        this.attemptNo = 0;
        this.lastSeq = state.seq;
        this.resyncing = false;
        if (this.target.kind === 'mint' || this.target.kind === 'call') {
          // The mint answered: from here on this is a join, with the creator
          // token as the grant (the token arrives ONLY in this snapshot).
          this.target = { kind: 'join', code: state.code };
        }
        if (state.creatorToken.length > 0) {
          this.grant = { kind: 'creator', tokenHex: bytesToHex(state.creatorToken) };
        }
        this.cb.onState(state);
        const had = this.attachGranted;
        this.attachGranted = (state.flags & ROOM_STATE_FLAG_ATTACH_OK) !== 0;
        const accepted = this.attachGranted ? this.secretTries.shift() : undefined;
        if (accepted) {
          // What a reconnect joins with from now on. A session that had the
          // grant keeps what gave it: this snapshot may be a resync's.
          if (!had) {
            if (this.grant?.kind !== 'creator') this.grant = { kind: 'attach', secret: accepted.secret };
            this.cb.onSecretAccepted?.(accepted.secret);
          }
          accepted.answer('ok');
        }
        return;
      }
      if (type !== TYPE_ROOM_EVENT) return; // unknown types are ignored, not fatal
      let ev: RoomEvent;
      try {
        ev = parseRoomEvent(rec);
      } catch (e) {
        if (e instanceof RoomUnknownKindError) {
          // A reserved (chat/voice) kind from a newer relay: it still
          // occupies a sequence number.
          if (e.seq !== undefined && e.seq > this.lastSeq) this.lastSeq = e.seq;
          return;
        }
        throw e;
      }
      if (ev.kind === ROOM_EVENT_COMMAND_REJECTED) {
        // Carries the CURRENT seq without advancing it.
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        if (ev.command === ROOM_COMMAND_PRESENT_SECRET) {
          this.secretTries.shift()?.answer(
            ev.reason === ROOM_REJECT_BAD_PROOF
              ? 'wrong'
              : ev.reason === ROOM_REJECT_UNAVAILABLE
                ? 'unavailable'
                : ev.reason === ROOM_REJECT_FORBIDDEN
                  ? 'closed'
                  : 'dial',
          );
          return;
        }
        if (!this.resyncing) this.cb.onEvent(ev);
        return;
      }
      // R79's two voice events are out of sequence the same way (they go only
      // to voice-capable participants, so they cannot occupy a number). Both
      // are whole answers, not deltas — a ticket, a full roster snapshot — so
      // they are delivered even while a resync is pending.
      if (ev.kind === ROOM_EVENT_VOICE_TICKET) {
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        this.cb.onVoiceTicket?.(ev.voiceUrl, ev.voiceTicket.slice());
        return;
      }
      if (ev.kind === ROOM_EVENT_VOICE_ROSTER_UPDATED) {
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        this.cb.onEvent(ev);
        return;
      }
      // R91's VoicePrivacy (docs/95 D13) is the third: a whole answer of one
      // bit, sent after every RoomState and on every change.
      if (ev.kind === ROOM_EVENT_VOICE_PRIVACY) {
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        this.cb.onEvent(ev);
        return;
      }
      // …and R91's VoiceListening (docs/95 OD15) the fourth: the whole set of
      // listen-only participants, after a RoomState and on every change.
      if (ev.kind === ROOM_EVENT_VOICE_LISTENING) {
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        this.cb.onEvent(ev);
        return;
      }
      // R89's three camera events (docs/93 §5.1) are out of sequence too, and
      // whole answers as the voice ones are: two tickets for this participant
      // alone, and a full roster snapshot.
      if (ev.kind === ROOM_EVENT_CAMERA_TICKET) {
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        this.cb.onCameraTicket?.(ev.cameraNonce.slice(), ev.cameraTicket.slice());
        return;
      }
      if (ev.kind === ROOM_EVENT_CAMERA_VIEW_TICKET) {
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        this.cb.onCameraViewTicket?.(ev.cameraViewTtlMillis, ev.cameraViewTicket.slice());
        return;
      }
      if (ev.kind === ROOM_EVENT_TELEMETRY_HELLO) {
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        this.cb.onTelemetryHello?.(ev.telemetryHello, ev.telemetryUrl);
        return;
      }
      if (ev.kind === ROOM_EVENT_CAMERA_ROSTER_UPDATED) {
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        this.cb.onEvent(ev);
        return;
      }
      // R97's admission events (docs/100 D10) and the desktop share's (§5.11)
      // are all out of sequence and whole answers. The two credentials go to
      // their own callbacks, never through onEvent (the store).
      if (ev.kind === ROOM_EVENT_PASS) {
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        // Presented on this session's own reconnects (a 4002 drain) where
        // nothing stronger is held: a creator token or an attach secret is
        // already a pass.
        if (this.grant === null || this.grant.kind === 'pass') {
          this.grant = { kind: 'pass', passHex: bytesToHex(ev.pass) };
        }
        this.cb.onPass?.(ev.pass.slice());
        return;
      }
      if (ev.kind === ROOM_EVENT_SHARE_HANDOFF) {
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        this.cb.onShareHandoff?.(ev.shareTicket.slice(), ev.shareClaimKey.slice());
        return;
      }
      if (ev.kind === ROOM_EVENT_COMPANION_KEY) {
        // For a desktop companion only; a browser is never one.
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        return;
      }
      // R100's ReportAck (docs/103 D4): out of sequence, to the reporter only.
      if (ev.kind === ROOM_EVENT_REPORT_ACK) {
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        this.cb.onReportAck?.(ev.reportId);
        return;
      }
      if (ev.kind === ROOM_EVENT_REMOVED) {
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        this.removed = true;
        this.cb.onEvent(ev);
        return;
      }
      if (
        ev.kind === ROOM_EVENT_KNOCK_QUEUE ||
        ev.kind === ROOM_EVENT_KNOCK_ANSWERED ||
        ev.kind === ROOM_EVENT_ASK_TO_JOIN ||
        ev.kind === ROOM_EVENT_SHARE_ENDED ||
        // R100 (docs/103 D18): the room's stream owners, at the current seq.
        ev.kind === ROOM_EVENT_STREAM_OWNERS
      ) {
        if (ev.seq > this.lastSeq + 1) this.noteGap(ev.seq);
        this.cb.onEvent(ev);
        return;
      }
      if (ev.seq <= this.lastSeq) return; // a duplicate/stale delta
      if (ev.seq > this.lastSeq + 1) {
        this.noteGap(ev.seq);
        return;
      }
      this.lastSeq = ev.seq;
      if (ev.kind === ROOM_EVENT_ROOM_ENDING) this.endingReason = ev.reason;
      if (!this.resyncing) this.cb.onEvent(ev);
    } catch (e) {
      // A malformed record from the relay: the stream cannot be resynchronized
      // (length-prefixed), so drop the connection and let reconnect rebuild
      // from a fresh RoomState.
      const msg = e instanceof WireError ? e.message : String(e);
      log.warn('room control record unreadable; reconnecting:', msg);
      this.settle(attempt, null, `malformed control record: ${msg}`);
    }
  }

  private noteGap(seq: number): void {
    if (this.resyncing) return;
    log.info(`room event gap: expected ${this.lastSeq + 1}, got ${seq}; requesting resync`);
    this.resync();
  }

  // ---- Endings -------------------------------------------------------------

  private settle(attempt: Attempt, code: number | null, reason: string): void {
    if (attempt.settled) return;
    attempt.settled = true;
    if (this.attempt === attempt) this.attempt = null;
    this.dropSecretTries();
    this.attachGranted = false;
    try {
      attempt.writer.releaseLock();
    } catch {
      // the stream is gone
    }
    // The read loop can end with the session still open (a framing error),
    // and a reconnect must not leave it behind as a second participant.
    try {
      attempt.wt.close();
    } catch {
      // already closed
    }
    if (this.stopped) return;
    this.lastReason = reason;

    // R97 (docs/100 D13): removed by a keeper. The Removed record is what a
    // browser reads (Chrome never sees the 4021); either one is the removal.
    if (this.removed || code === CLOSE_CODE_ROOM_REMOVED) {
      log.info('removed from the room by a keeper.');
      this.stopped = true;
      if (this.cb.onRemoved) this.cb.onRemoved();
      else this.cb.onEnded(this.endingReason);
      return;
    }
    if (isTerminalRoomClose(code)) {
      log.info(`room ended by relay (code ${CLOSE_CODE_ROOM_ENDED}).`);
      this.stopped = true;
      this.cb.onEnded(this.endingReason);
      return;
    }
    // A RoomEnding already said the room is over, so whatever ended the
    // session after it is that ending — even with no code. Chrome never
    // receives the 4007: the relay's close packet puts STOP_SENDING on the
    // CONNECT stream ahead of the close capsule, and Chrome fails the
    // session on it ("Connection lost."). RoomEnding is the room's
    // in-band close notice. Reconnecting into the gone room only spun the
    // "Reconnecting…" pill until the budget ran out.
    if (this.endingReason !== null) {
      log.info(`room ended by relay (RoomEnding, then the session closed with code ${code ?? 'none'}).`);
      this.stopped = true;
      this.cb.onEnded(this.endingReason);
      return;
    }
    if (this.shouldRetryWithoutAsk(attempt, code)) {
      this.askRetried = true;
      this.askRefusedCode = code;
      if (this.everJoined) {
        log.info('room hello with the ask-to-join capability went unanswered; reconnecting without it.');
        this.scheduleReconnect(code);
        return;
      }
      log.info('room hello with the ask-to-join capability went unanswered; dialling once without it.');
      void this.dial().catch((e) => {
        if (this.stopped) return;
        this.stopped = true;
        this.cb.onError(e instanceof RoomConnectError ? e : new RoomConnectError('refused', REFUSED_MESSAGE));
      });
      return;
    }
    if (this.shouldRetryWithoutCamera(attempt, code)) {
      this.cameraRetried = true;
      this.cameraRefusedCode = code;
      if (this.everJoined) {
        // A reconnect: the next attempt of the usual ladder goes without it.
        log.info('room hello with the camera capability went unanswered; reconnecting without it.');
        this.scheduleReconnect(code);
        return;
      }
      log.info('room hello with the camera capability went unanswered; dialling once without it.');
      void this.dial().catch((e) => {
        if (this.stopped) return;
        this.stopped = true;
        this.cb.onError(e instanceof RoomConnectError ? e : new RoomConnectError('refused', REFUSED_MESSAGE));
      });
      return;
    }
    if (!attempt.gotState) {
      if (!this.everJoined) {
        // Never got in: a post-upgrade refusal with the status as the code.
        this.stopped = true;
        this.cb.onError(failureForClose(code));
        return;
      }
      if (code === CLOSE_NOT_FOUND) {
        // Reconnected into a room that ended meanwhile.
        this.stopped = true;
        this.cb.onEnded(this.endingReason);
        return;
      }
    }
    this.scheduleReconnect(code);
  }

  // docs/93 D3 b. Once per hello with the bit, and never against a relay
  // that has answered the bit before. A status the relay closed with on
  // purpose (not found, full, forbidden) is an answer about the room, not
  // about the hello.
  // R97 (docs/100 D11): the Ask to join bit, first. A relay older than R89
  // refuses the camera bit too: its second refusal then drops that one.
  private shouldRetryWithoutAsk(attempt: Attempt, code: number | null): boolean {
    if (!attempt.sentAsk || attempt.gotState || this.askRetried) return false;
    if (askHelloAccepted.has(relayKey(this.opts.serverUrl))) return false;
    return code === null || code === CLOSE_BAD_REQUEST;
  }

  private shouldRetryWithoutCamera(attempt: Attempt, code: number | null): boolean {
    if (!attempt.sentCamera || attempt.gotState || this.cameraRetried) return false;
    if (cameraHelloAccepted.has(relayKey(this.opts.serverUrl))) return false;
    return code === null || code === CLOSE_BAD_REQUEST;
  }

  private scheduleReconnect(closeCode: number | null): void {
    this.attemptNo += 1;
    if (this.attemptNo > RECONNECT_MAX_ATTEMPTS) {
      this.stopped = true;
      this.cb.onError(
        new RoomConnectError(
          'lost',
          `reconnect failed after ${RECONNECT_MAX_ATTEMPTS} attempts: ${this.lastReason}`,
          closeCode,
        ),
      );
      return;
    }
    const delayMs = reconnectDelayMs(this.attemptNo, closeCode);
    log.info(`room reconnect attempt ${this.attemptNo}/${RECONNECT_MAX_ATTEMPTS} in ${delayMs}ms (${this.lastReason})`);
    this.cb.onReconnecting({ attempt: this.attemptNo, delayMs, reason: this.lastReason, closeCode });
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tryReconnect();
    }, delayMs);
  }

  private async tryReconnect(): Promise<void> {
    if (this.stopped) return;
    try {
      await this.dial();
    } catch (e) {
      // A failed reconnect dial consumes budget so a dead relay burns out.
      this.lastReason = e instanceof Error ? e.message : String(e);
      if (!this.stopped) this.scheduleReconnect(null);
    }
  }

  private closeAttempt(): void {
    const a = this.attempt;
    if (!a) return;
    this.attempt = null;
    a.settled = true;
    try {
      a.writer.releaseLock();
    } catch {
      // the stream is gone
    }
    try {
      a.wt.close();
    } catch {
      // already closed
    }
  }

  // ---- Writing -------------------------------------------------------------

  private send(cmd: RoomCommand): void {
    let msg: Uint8Array;
    try {
      msg = encodeRoomCommand(cmd);
    } catch (e) {
      log.warn('room command not sent:', e);
      return;
    }
    this.write(msg);
  }

  private write(msg: Uint8Array): void {
    const a = this.attempt;
    if (!a || a.settled) return; // not connected: the next connect re-sends what matters
    const record = encodeRoomRecord(msg);
    this.writeChain = this.writeChain
      .then(() => a.writer.write(record))
      .catch((e) => {
        // The read loop reports the death; a failed write is only noise here.
        if (!a.settled) log.info('room control write failed:', e);
      });
  }
}
