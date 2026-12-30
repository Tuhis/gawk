// The room control session against a scripted WebTransport: hello on the
// one bidi stream, state replace, event delivery with sequence checking,
// resync on a gap, 4007 terminal, everything else reconnecting with the
// shared ladder and a re-sent hello (nickname remembered, attach re-sent).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RoomConnectError,
  RoomSession,
  relayRefusesCameraHello,
  resetCameraHelloMemoryForTest,
  type RoomSessionCallbacks,
} from './room-session';
import {
  CLOSE_CODE_ROOM_ENDED,
  CLOSE_CODE_SERVER_DRAINING,
  ROOM_CAP_CAMERA,
  ROOM_CAP_VOICE,
  ROOM_COMMAND_CAMERA_ATTACH,
  ROOM_COMMAND_CAMERA_START,
  ROOM_COMMAND_CAMERA_STOP,
  ROOM_COMMAND_CAMERA_WATCH,
  ROOM_EVENT_CAMERA_ROSTER_UPDATED,
  ROOM_EVENT_CAMERA_TICKET,
  ROOM_EVENT_CAMERA_VIEW_TICKET,
  ROOM_COMMAND_VOICE_JOIN,
  ROOM_EVENT_VOICE_LISTENING,
  ROOM_EVENT_VOICE_PRIVACY,
  ROOM_EVENT_VOICE_ROSTER_UPDATED,
  ROOM_EVENT_VOICE_TICKET,
  ROOM_VOICE_PRIVACY_FLAG_PRIVATE,
  ROOM_VOICE_ROSTER_FLAG_AVAILABLE,
  ROOM_CLIENT_WEB_BROADCASTER,
  ROOM_CLIENT_WEB_VIEWER,
  ROOM_COMMAND_ATTACH,
  ROOM_COMMAND_RESYNC,
  ROOM_COMMAND_SET_NICKNAME,
  ROOM_END_REASON_CREATOR,
  ROOM_EVENT_COMMAND_REJECTED,
  ROOM_EVENT_PARTICIPANT_JOINED,
  ROOM_EVENT_PARTICIPANT_LEFT,
  ROOM_EVENT_ROOM_ENDING,
  ROOM_REJECT_LIMIT,
  ROOM_STATE_FLAG_CREATOR,
  ROOM_STATE_FLAG_DYNAMIC,
  RoomRecordReader,
  TYPE_ROOM_COMMAND,
  TYPE_ROOM_HELLO,
  TYPE_ROOM_STATE,
  encodeRoomEvent,
  encodeRoomRecord,
  encodeRoomState,
  parseRoomCommand,
  parseRoomHello,
  type RoomEvent,
  type RoomState,
  ROOM_COMMAND_PRESENT_SECRET,
  ROOM_REJECT_BAD_PROOF,
  ROOM_REJECT_FORBIDDEN,
  ROOM_REJECT_UNAVAILABLE,
  ROOM_REJECT_UNSUPPORTED,
  ROOM_STATE_FLAG_ATTACH_OK,
} from './wire';
import { ABRUPT_DROP_RETRY_DELAY_MS } from './reconnect';
import {
  RELAY_NOTICE_REPORTS,
  REPORT_CATEGORY_SPAM,
  REPORT_TARGET_PERSON,
  ROOM_COMMAND_REPORT,
  ROOM_EVENT_REPORT_ACK,
  ROOM_EVENT_STREAM_OWNERS,
  encodeLocalRelayOffer,
  encodeRelayIdentity,
  relayTakesReports,
  type RelayIdentityMessage,
} from './wire';
import type { LocalRelayEvent } from './local-relay';
import { DIAL_ATTEMPT_TIMEOUT_MS, DIAL_TIMEOUT_MS } from './connection';

// ---- A scripted WebTransport --------------------------------------------

interface FakeWt {
  url: string;
  init: WebTransportOptions | undefined;
  // What the client wrote, parsed back into records.
  written: Uint8Array[];
  push(record: Uint8Array): void;
  // Raw bytes on the control stream, bypassing the record framing.
  pushRaw(bytes: Uint8Array): void;
  // End the session: the readable closes and wt.closed settles with the code.
  end(closeCode?: number, reason?: string): void;
  // Break it: wt.closed rejects.
  crash(): void;
  // Open a server uni stream holding one whole message.
  pushUni(msg: Uint8Array): void;
  closeCalls: number;
}

const fakes: FakeWt[] = [];
// When set, the next constructed session's `ready` rejects (pre-upgrade
// refusal — the browser hides the status).
let refuseNext = false;
// When set, every constructed session's `ready` rejects (a dead relay).
let refuseAll = false;
// How many of the next constructed sessions never hear back: `ready` stays
// pending (a handshake whose packets were lost).
let hangNext = 0;
// When set, createBidirectionalStream() waits for releaseStream().
let holdStream = false;
let releaseStream: () => void = () => {};

function installFakeWebTransport() {
  vi.stubGlobal(
    'WebTransport',
    class {
      ready: Promise<void>;
      closed: Promise<{ closeCode?: number; reason?: string }>;
      private resolveClosed!: (v: { closeCode?: number; reason?: string }) => void;
      private rejectClosed!: (e: unknown) => void;
      private readableCtl!: ReadableStreamDefaultController<Uint8Array>;
      private readable: ReadableStream<Uint8Array>;
      private uniCtl!: ReadableStreamDefaultController<ReadableStream<Uint8Array>>;
      incomingUnidirectionalStreams: ReadableStream<ReadableStream<Uint8Array>>;
      private fake: FakeWt;
      constructor(url: string, init?: WebTransportOptions) {
        this.closed = new Promise((res, rej) => {
          this.resolveClosed = res;
          this.rejectClosed = rej;
        });
        this.readable = new ReadableStream<Uint8Array>({
          start: (c) => {
            this.readableCtl = c;
          },
        });
        this.incomingUnidirectionalStreams = new ReadableStream<ReadableStream<Uint8Array>>({
          start: (c) => {
            this.uniCtl = c;
          },
        });
        const written: Uint8Array[] = [];
        const reader = new RoomRecordReader();
        const fake: FakeWt = {
          url,
          init,
          written,
          closeCalls: 0,
          push: (rec) => this.readableCtl.enqueue(encodeRoomRecord(rec)),
          pushRaw: (bytes) => this.readableCtl.enqueue(bytes),
          pushUni: (msg) =>
            this.uniCtl.enqueue(
              new ReadableStream<Uint8Array>({
                start(c) {
                  c.enqueue(msg);
                  c.close();
                },
              }),
            ),
          end: (closeCode, reason) => {
            try {
              this.readableCtl.close();
            } catch {
              // already closed
            }
            this.resolveClosed(closeCode === undefined ? {} : { closeCode, reason });
          },
          crash: () => {
            try {
              this.readableCtl.error(new Error('reset'));
            } catch {
              // already closed
            }
            this.rejectClosed(new Error('connection lost'));
          },
        };
        this.fake = fake;
        this.writable = new WritableStream<Uint8Array>({
          write(chunk) {
            for (const rec of reader.push(chunk)) written.push(rec);
          },
        });
        fakes.push(fake);
        if (hangNext > 0) {
          hangNext--;
          this.ready = new Promise<void>(() => {});
        } else if (refuseNext || refuseAll) {
          refuseNext = false;
          this.ready = Promise.reject(new Error('WebTransport connection rejected'));
          this.ready.catch(() => {});
          // `closed` deliberately not pre-caught: the dial must handle it.
          this.rejectClosed(new Error('rejected'));
        } else {
          this.ready = Promise.resolve();
        }
      }
      private writable: WritableStream<Uint8Array>;
      async createBidirectionalStream() {
        if (holdStream) await new Promise<void>((r) => (releaseStream = r));
        return { readable: this.readable, writable: this.writable };
      }
      close() {
        this.fake.closeCalls++;
        this.fake.end();
      }
    },
  );
}

// Fake timers are on: advancing by 0 drains microtasks AND the zero-delay
// timers the session's read loop / reconnect scheduling use.
const flush = () => vi.advanceTimersByTimeAsync(0);

function baseState(over: Partial<RoomState> = {}): RoomState {
  return {
    flags: 0,
    caps: 0,
    seq: 10,
    yourId: 2,
    code: 'TuhisRoom',
    displayName: '',
    creatorToken: new Uint8Array(0),
    key: new Uint8Array([1, 2, 3, 4, 5, 6]),
    attachments: [],
    participants: [{ id: 2, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname: 'me', identity: '' }],
    ...over,
  };
}

function joined(seq: number, id: number): RoomEvent {
  return {
    seq,
    kind: ROOM_EVENT_PARTICIPANT_JOINED,
    participant: { id, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname: `p${id}`, identity: '' },
  };
}

function makeCallbacks() {
  const events: RoomEvent[] = [];
  const states: RoomState[] = [];
  const cb: RoomSessionCallbacks = {
    onConnected: vi.fn(),
    onState: (s) => states.push(s),
    onEvent: (e) => events.push(e),
    onReconnecting: vi.fn(),
    onEnded: vi.fn(),
    onError: vi.fn(),
    onSecretAccepted: vi.fn(),
  };
  return { cb, events, states };
}

function commandsOf(wt: FakeWt) {
  return wt.written.filter((r) => r[1] === TYPE_ROOM_COMMAND).map((r) => parseRoomCommand(r));
}

beforeEach(() => {
  fakes.length = 0;
  refuseNext = false;
  refuseAll = false;
  hangNext = 0;
  holdStream = false;
  resetCameraHelloMemoryForTest();
  installFakeWebTransport();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('RoomSession dial + hello', () => {
  it('dials /room/<code> with the grant and cert hash, and sends the hello first', async () => {
    const { cb } = makeCallbacks();
    const s = new RoomSession(
      {
        serverUrl: 'https://relay.test:4433/',
        certHashHex: 'ab'.repeat(32),
        target: { kind: 'join', code: 'TuhisRoom' },
        nickname: 'tuhis',
        clientKind: ROOM_CLIENT_WEB_VIEWER,
        grant: { kind: 'attach', secret: 's3cret' },
      },
      cb,
    );
    await s.start();
    await flush();
    expect(fakes).toHaveLength(1);
    const wt = fakes[0];
    expect(wt.url).toBe('https://relay.test:4433/room/TuhisRoom?name=tuhis&attach=s3cret');
    expect(wt.init?.serverCertificateHashes?.[0]?.algorithm).toBe('sha-256');
    expect(cb.onConnected).toHaveBeenCalledTimes(1);
    expect(wt.written[0][1]).toBe(TYPE_ROOM_HELLO);
    expect(parseRoomHello(wt.written[0])).toEqual({
      protocol: 1,
      clientKind: ROOM_CLIENT_WEB_VIEWER,
      wantCaps: 0,
      nickname: 'tuhis',
    });
    s.stop();
  });

  // R74 (docs/76 §6.12): /room sessions get 0x18 from a PoP and 0x19 from
  // home too; a client that follows offers says lr=1 on the CONNECT.
  it('says lr=1 when it follows offers, and hands a LocalRelayOffer to onLocalRelay', async () => {
    const { cb } = makeCallbacks();
    const seen: LocalRelayEvent[] = [];
    const s = new RoomSession(
      {
        serverUrl: 'https://relay.test:4433',
        target: { kind: 'join', code: 'TuhisRoom' },
        nickname: '',
        clientKind: ROOM_CLIENT_WEB_VIEWER,
        followOffers: true,
      },
      { ...cb, onLocalRelay: (ev) => seen.push(ev) },
    );
    await s.start();
    await flush();
    expect(fakes[0].url).toBe('https://relay.test:4433/room/TuhisRoom?lr=1');
    const offer = {
      handle: 'h-1',
      name: 'Assembly 2026',
      validity: 60,
      candidates: [{ url: 'https://192.168.1.20:4433', hashes: [new Uint8Array(32)] }],
    };
    fakes[0].pushUni(encodeLocalRelayOffer(offer));
    await flush();
    expect(seen).toHaveLength(1);
    expect(seen[0].kind === 'offer' && seen[0].offer.handle).toBe('h-1');
    s.stop();
  });

  // Hide/Show on the party wall (docs/76 item 34): the broadcaster's own
  // control session to the wall proves the broadcast is its own with the
  // resume token, as a mint does, so the PoP can vouch for the command.
  it('a join with a broadcast proof carries broadcast= and resume=', async () => {
    const { cb } = makeCallbacks();
    const s = new RoomSession(
      {
        serverUrl: 'https://relay.test:4433',
        target: { kind: 'join', code: 'assembly-2026' },
        nickname: '',
        clientKind: ROOM_CLIENT_WEB_BROADCASTER,
        proof: { broadcastId: 'K7XQ2M', resumeTokenHex: 'ab'.repeat(16) },
      },
      cb,
    );
    await s.start();
    await flush();
    expect(fakes[0].url).toBe(`https://relay.test:4433/room/assembly-2026?broadcast=K7XQ2M&resume=${'ab'.repeat(16)}`);
    s.stop();
  });

  it('a mint dials /room/new with the proof, then becomes a join holding the creator token', async () => {
    const { cb, states } = makeCallbacks();
    const s = new RoomSession(
      {
        serverUrl: 'https://relay.test:4433',
        target: { kind: 'mint', broadcastId: 'AB2CD3', resumeTokenHex: 'a0'.repeat(16), label: 'tuhis' },
        nickname: 'tuhis',
        clientKind: ROOM_CLIENT_WEB_BROADCASTER,
      },
      cb,
    );
    await s.start();
    await flush();
    expect(fakes[0].url).toBe(
      `https://relay.test:4433/room/new?name=tuhis&broadcast=AB2CD3&resume=${'a0'.repeat(16)}&label=tuhis`,
    );
    const token = new Uint8Array(16).map((_, i) => i);
    fakes[0].push(
      encodeRoomState(
        baseState({
          flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR,
          code: '5UP4XW',
          creatorToken: token,
        }),
      ),
    );
    await flush();
    expect(states).toHaveLength(1);
    expect(s.code).toBe('5UP4XW');

    // A reconnect now dials the minted code with the creator token.
    fakes[0].crash();
    await flush();
    await vi.advanceTimersByTimeAsync(ABRUPT_DROP_RETRY_DELAY_MS);
    await flush();
    expect(fakes).toHaveLength(2);
    expect(fakes[1].url).toBe('https://relay.test:4433/room/5UP4XW?name=tuhis&creator=000102030405060708090a0b0c0d0e0f');
    s.stop();
  });

  it('a first dial the relay refuses rejects start() as "not found or refused"', async () => {
    refuseNext = true;
    const { cb } = makeCallbacks();
    const s = new RoomSession(
      {
        serverUrl: 'https://relay.test:4433',
        target: { kind: 'join', code: 'NOPE99' },
        nickname: '',
        clientKind: ROOM_CLIENT_WEB_VIEWER,
      },
      cb,
    );
    const err = await s.start().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RoomConnectError);
    expect(err).toMatchObject({ kind: 'refused' });
    expect(cb.onError).not.toHaveBeenCalled();
  });

  // The Firefox "stuck until reload" bug: a room dial whose handshake never
  // settled held the screen in "Joining the room…" forever.
  it('an unanswered first dial is abandoned and retried on a fresh session', async () => {
    hangNext = 1;
    const { cb } = makeCallbacks();
    const s = new RoomSession(
      { serverUrl: 'https://relay.test:4433', target: { kind: 'join', code: 'TuhisRoom' }, nickname: 'me', clientKind: ROOM_CLIENT_WEB_VIEWER },
      cb,
    );
    let started = false;
    void s.start().then(() => (started = true));
    await vi.advanceTimersByTimeAsync(DIAL_ATTEMPT_TIMEOUT_MS);
    expect(fakes).toHaveLength(2);
    expect(fakes[0].closeCalls).toBe(1);
    expect(fakes[1].url).toBe(fakes[0].url);
    await flush();
    expect(started).toBe(true);
    expect(cb.onConnected).toHaveBeenCalledTimes(1);
    expect(fakes[0].written).toHaveLength(0);
    expect(fakes[1].written[0][1]).toBe(TYPE_ROOM_HELLO);
    s.stop();
  });

  it('a first dial nobody answers rejects start() as "unreachable", not "refused"', async () => {
    hangNext = Infinity;
    const { cb } = makeCallbacks();
    const s = new RoomSession(
      { serverUrl: 'https://relay.test:4433', target: { kind: 'join', code: 'TuhisRoom' }, nickname: '', clientKind: ROOM_CLIENT_WEB_VIEWER },
      cb,
    );
    const result = s.start().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(DIAL_TIMEOUT_MS);
    const err = await result;
    expect(err).toBeInstanceOf(RoomConnectError);
    expect(err).toMatchObject({ kind: 'unreachable' });
    expect(fakes.every((f) => f.closeCalls === 1)).toBe(true);
    expect(cb.onError).not.toHaveBeenCalled();
  });

  it('stop() during an unanswered dial closes it and dials nothing more', async () => {
    hangNext = Infinity;
    const { cb } = makeCallbacks();
    const s = new RoomSession(
      { serverUrl: 'https://relay.test:4433', target: { kind: 'join', code: 'TuhisRoom' }, nickname: '', clientKind: ROOM_CLIENT_WEB_VIEWER },
      cb,
    );
    const result = s.start().then(
      () => 'resolved',
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(1000);
    s.stop();
    expect(await result).toBe('resolved');
    expect(fakes).toHaveLength(1);
    expect(fakes[0].closeCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(DIAL_TIMEOUT_MS);
    expect(fakes).toHaveLength(1);
    expect(cb.onConnected).not.toHaveBeenCalled();
    expect(cb.onError).not.toHaveBeenCalled();
  });

  it('a post-upgrade close before any state maps the status code to a failure kind', async () => {
    for (const [code, kind] of [
      [429, 'full'],
      [404, 'notFound'],
      [403, 'forbidden'],
      [400, 'refused'],
    ] as const) {
      fakes.length = 0;
      const { cb } = makeCallbacks();
      const s = new RoomSession(
        {
          serverUrl: 'https://relay.test:4433',
          target: { kind: 'join', code: 'AB2CD3' },
          nickname: 'x',
          clientKind: ROOM_CLIENT_WEB_VIEWER,
        },
        cb,
      );
      await s.start();
      await flush();
      fakes[0].end(code, 'refused');
      await flush();
      await vi.advanceTimersByTimeAsync(300);
      expect(cb.onError).toHaveBeenCalledTimes(1);
      expect((cb.onError as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ kind, closeCode: code });
      expect(cb.onReconnecting).not.toHaveBeenCalled();
    }
  });
});

describe('RoomSession state + events', () => {
  async function connected() {
    const made = makeCallbacks();
    const s = new RoomSession(
      {
        serverUrl: 'https://relay.test:4433',
        target: { kind: 'join', code: 'TuhisRoom' },
        nickname: 'me',
        clientKind: ROOM_CLIENT_WEB_VIEWER,
      },
      made.cb,
    );
    await s.start();
    await flush();
    fakes[0].push(encodeRoomState(baseState({ seq: 10 })));
    await flush();
    return { s, ...made, wt: fakes[0] };
  }

  it('delivers the state and in-order events', async () => {
    const { s, states, events, wt } = await connected();
    expect(states).toHaveLength(1);
    wt.push(encodeRoomEvent(joined(11, 3)));
    wt.push(encodeRoomEvent({ seq: 12, kind: ROOM_EVENT_PARTICIPANT_LEFT, participant: { id: 3 } }));
    await flush();
    expect(events.map((e) => e.seq)).toEqual([11, 12]);
    s.stop();
  });

  it('sends Resync on a sequence gap and ignores deltas until the next state', async () => {
    const { s, states, events, wt } = await connected();
    wt.push(encodeRoomEvent(joined(11, 3)));
    wt.push(encodeRoomEvent(joined(13, 5))); // 12 missed
    await flush();
    expect(events.map((e) => e.seq)).toEqual([11]);
    const cmds = commandsOf(wt);
    expect(cmds.at(-1)).toEqual({ kind: ROOM_COMMAND_RESYNC });
    // Deltas in the resync window are dropped; the snapshot replaces.
    wt.push(encodeRoomEvent(joined(14, 6)));
    wt.push(encodeRoomState(baseState({ seq: 14 })));
    wt.push(encodeRoomEvent(joined(15, 7)));
    await flush();
    expect(states).toHaveLength(2);
    expect(events.map((e) => e.seq)).toEqual([11, 15]);
    // Exactly one Resync for one gap.
    expect(commandsOf(wt).filter((c) => c.kind === ROOM_COMMAND_RESYNC)).toHaveLength(1);
    s.stop();
  });

  it('a CommandRejected carries the current seq and is delivered without advancing it', async () => {
    const { s, events, wt } = await connected();
    wt.push(
      encodeRoomEvent({
        seq: 10,
        kind: ROOM_EVENT_COMMAND_REJECTED,
        command: ROOM_COMMAND_ATTACH,
        reason: ROOM_REJECT_LIMIT,
        message: 'room full',
      }),
    );
    wt.push(encodeRoomEvent(joined(11, 3)));
    await flush();
    expect(events.map((e) => e.kind)).toEqual([ROOM_EVENT_COMMAND_REJECTED, ROOM_EVENT_PARTICIPANT_JOINED]);
    expect(commandsOf(wt).some((c) => c.kind === ROOM_COMMAND_RESYNC)).toBe(false);
    s.stop();
  });

  it('a duplicate delta is dropped', async () => {
    const { s, events, wt } = await connected();
    wt.push(encodeRoomEvent(joined(11, 3)));
    wt.push(encodeRoomEvent(joined(11, 3)));
    await flush();
    expect(events).toHaveLength(1);
    s.stop();
  });
});

describe('RoomSession endings', () => {
  async function connected() {
    const made = makeCallbacks();
    const s = new RoomSession(
      {
        serverUrl: 'https://relay.test:4433',
        target: { kind: 'join', code: 'TuhisRoom' },
        nickname: 'me',
        clientKind: ROOM_CLIENT_WEB_BROADCASTER,
      },
      made.cb,
    );
    await s.start();
    await flush();
    fakes[0].push(encodeRoomState(baseState({ seq: 10 })));
    await flush();
    return { s, ...made };
  }

  it('4007 is terminal: onEnded with the RoomEnding reason, no reconnect', async () => {
    const { s, cb } = await connected();
    fakes[0].push(encodeRoomEvent({ seq: 11, kind: ROOM_EVENT_ROOM_ENDING, reason: ROOM_END_REASON_CREATOR }));
    await flush();
    fakes[0].end(CLOSE_CODE_ROOM_ENDED, 'room ended');
    await flush();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(cb.onEnded).toHaveBeenCalledWith(ROOM_END_REASON_CREATOR);
    expect(cb.onReconnecting).not.toHaveBeenCalled();
    expect(fakes).toHaveLength(1);
    s.stop();
  });

  // What Chrome actually delivers: the relay's close packet carries
  // STOP_SENDING on the CONNECT stream AHEAD of the 4007 capsule (quic-go packs control frames before stream data), and Chrome
  // fails the session on it — wt.closed rejects "Connection lost." with no
  // code. The RoomEnding that preceded it is the relay's word that
  // the room is over; reconnecting into a gone room only looped the
  // "Reconnecting…" pill until the budget ran out.
  it('a RoomEnding followed by a session loss WITHOUT a close code is still the end', async () => {
    const { s, cb } = await connected();
    fakes[0].push(encodeRoomEvent({ seq: 11, kind: ROOM_EVENT_ROOM_ENDING, reason: ROOM_END_REASON_CREATOR }));
    await flush();
    fakes[0].crash();
    await flush();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(cb.onEnded).toHaveBeenCalledWith(ROOM_END_REASON_CREATOR);
    expect(cb.onReconnecting).not.toHaveBeenCalled();
    expect(cb.onError).not.toHaveBeenCalled();
    expect(fakes).toHaveLength(1);
    s.stop();
  });

  it('4002 reconnects immediately, re-sending the hello with the remembered nickname and the attach', async () => {
    const { s, cb } = await connected();
    s.setNickname('renamed');
    s.attach('AB2CD3', 'a0'.repeat(16), 'my pov');
    await flush();
    expect(commandsOf(fakes[0]).map((c) => c.kind)).toEqual([ROOM_COMMAND_SET_NICKNAME, ROOM_COMMAND_ATTACH]);

    fakes[0].end(CLOSE_CODE_SERVER_DRAINING, 'draining');
    await flush();
    expect(cb.onReconnecting).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: 1, delayMs: 0, closeCode: CLOSE_CODE_SERVER_DRAINING }),
    );
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(fakes).toHaveLength(2);
    expect(fakes[1].url).toContain('name=renamed');
    expect(parseRoomHello(fakes[1].written[0]).nickname).toBe('renamed');
    // The attach travels again on the new connection, before any state.
    const cmds = commandsOf(fakes[1]);
    expect(cmds).toHaveLength(1);
    expect(cmds[0]).toMatchObject({ kind: ROOM_COMMAND_ATTACH, broadcastId: 'AB2CD3', label: 'my pov' });
    // And a detach clears the auto re-attach.
    s.detach('AB2CD3');
    fakes[1].push(encodeRoomState(baseState({ seq: 20 })));
    await flush();
    fakes[1].crash();
    await flush();
    await vi.advanceTimersByTimeAsync(ABRUPT_DROP_RETRY_DELAY_MS);
    await flush();
    expect(fakes).toHaveLength(3);
    expect(commandsOf(fakes[2])).toHaveLength(0);
    s.stop();
  });

  it('an abrupt drop follows the shared ladder and gives up as "lost"', async () => {
    const { s, cb } = await connected();
    fakes[0].crash();
    await flush();
    expect(cb.onReconnecting).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: 1, delayMs: ABRUPT_DROP_RETRY_DELAY_MS }),
    );
    // Every reconnect dial is refused: the budget burns out.
    refuseAll = true;
    for (let i = 0; i < 12; i++) {
      await vi.advanceTimersByTimeAsync(15_000);
      await flush();
    }
    expect(cb.onError).toHaveBeenCalledTimes(1);
    expect((cb.onError as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ kind: 'lost' });
    s.stop();
  });

  it('a reconnect that lands in an ended room (404 before state) reports ended', async () => {
    const { s, cb } = await connected();
    fakes[0].crash();
    await flush();
    await vi.advanceTimersByTimeAsync(ABRUPT_DROP_RETRY_DELAY_MS);
    await flush();
    expect(fakes).toHaveLength(2);
    fakes[1].end(404, 'gone');
    await flush();
    await vi.advanceTimersByTimeAsync(300);
    expect(cb.onEnded).toHaveBeenCalledWith(null);
    expect(cb.onError).not.toHaveBeenCalled();
    s.stop();
  });

  it('a malformed record closes the session and reconnects', async () => {
    const { s, cb } = await connected();
    fakes[0].push(new Uint8Array([1, TYPE_ROOM_STATE, 0xff]));
    await flush();
    await vi.advanceTimersByTimeAsync(ABRUPT_DROP_RETRY_DELAY_MS + 1000);
    await flush();
    expect(fakes[0].closeCalls).toBeGreaterThan(0);
    expect(cb.onReconnecting).toHaveBeenCalledTimes(1);
    expect(fakes).toHaveLength(2);
    s.stop();
  });

  it('a framing error closes the old session before reconnecting', async () => {
    const { s, cb } = await connected();
    fakes[0].pushRaw(new Uint8Array([0x00, 0x01]));
    await flush();
    await vi.advanceTimersByTimeAsync(ABRUPT_DROP_RETRY_DELAY_MS + 1000);
    await flush();
    expect(cb.onReconnecting).toHaveBeenCalledTimes(1);
    expect(fakes).toHaveLength(2);
    expect(fakes[0].closeCalls).toBe(1);
    s.stop();
  });

  it('stop() while the control stream opens closes the session and joins nothing', async () => {
    const { cb } = makeCallbacks();
    holdStream = true;
    const s = new RoomSession(
      { serverUrl: 'https://relay.test:4433', certHashHex: '', target: { kind: 'join', code: 'TuhisRoom' }, nickname: 'me', clientKind: ROOM_CLIENT_WEB_VIEWER, grant: null },
      cb,
    );
    const started = s.start();
    await flush();
    s.stop();
    releaseStream();
    await started.catch(() => {});
    await flush();
    expect(fakes[0].closeCalls).toBe(1);
    expect(fakes[0].written).toHaveLength(0);
    expect(cb.onConnected).not.toHaveBeenCalled();
  });

  it('stop() closes the transport and fires nothing', async () => {
    const { s, cb } = await connected();
    s.stop();
    await flush();
    expect(fakes[0].closeCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(cb.onReconnecting).not.toHaveBeenCalled();
    expect(cb.onEnded).not.toHaveBeenCalled();
    expect(cb.onError).not.toHaveBeenCalled();
  });
});

// R79 (docs/80 §11.1 C2, C3): voice on the room session.
describe('RoomSession voice', () => {
  async function connectedVoice(wantVoice: boolean) {
    const made = makeCallbacks();
    const tickets: [string, Uint8Array][] = [];
    const s = new RoomSession(
      {
        serverUrl: 'https://relay.test:4433',
        target: { kind: 'join', code: 'TuhisRoom' },
        nickname: 'me',
        clientKind: ROOM_CLIENT_WEB_VIEWER,
        wantVoice,
      },
      { ...made.cb, onVoiceTicket: (u, t) => tickets.push([u, t]) },
    );
    await s.start();
    await flush();
    return { s, ...made, tickets, wt: fakes[0] };
  }

  it('asks for ROOM_CAP_VOICE only when this browser can do voice', async () => {
    const a = await connectedVoice(true);
    expect(parseRoomHello(a.wt.written[0]).wantCaps).toBe(ROOM_CAP_VOICE);
    a.s.stop();
    fakes.length = 0;
    const b = await connectedVoice(false);
    expect(parseRoomHello(b.wt.written[0]).wantCaps).toBe(0);
    b.s.stop();
  });

  it('a mint with voice says voice=1 on /room/new', async () => {
    const { cb } = makeCallbacks();
    const s = new RoomSession(
      {
        serverUrl: 'https://relay.test:4433',
        target: { kind: 'mint', broadcastId: 'AB2CD3', resumeTokenHex: 'a0'.repeat(16), label: 't', voice: true },
        nickname: '',
        clientKind: ROOM_CLIENT_WEB_BROADCASTER,
      },
      cb,
    );
    await s.start();
    await flush();
    expect(new URL(fakes[0].url).searchParams.get('voice')).toBe('1');
    s.stop();
  });

  it('sendVoiceJoin writes VoiceJoin only once joined', async () => {
    const { s, wt } = await connectedVoice(true);
    expect(s.sendVoiceJoin()).toBe(false); // no RoomState yet
    wt.push(encodeRoomState(baseState({ seq: 10, caps: ROOM_CAP_VOICE })));
    await flush();
    expect(s.sendVoiceJoin()).toBe(true);
    await flush();
    expect(commandsOf(wt).map((c) => c.kind)).toEqual([ROOM_COMMAND_VOICE_JOIN]);
    s.stop();
    expect(s.sendVoiceJoin()).toBe(false);
  });

  it('voice events are out of sequence: delivered, never advancing seq, never a gap', async () => {
    const { s, wt, events, tickets } = await connectedVoice(true);
    wt.push(encodeRoomState(baseState({ seq: 10, caps: ROOM_CAP_VOICE })));
    // The roster right after RoomState carries the CURRENT seq.
    wt.push(
      encodeRoomEvent({
        seq: 10,
        kind: ROOM_EVENT_VOICE_ROSTER_UPDATED,
        voiceFlags: ROOM_VOICE_ROSTER_FLAG_AVAILABLE,
        voiceRoster: [{ session: 3, kind: 0, participantId: 0, flags: 0, name: 'bob' }],
      }),
    );
    wt.push(encodeRoomEvent({ seq: 10, kind: ROOM_EVENT_VOICE_TICKET, voiceUrl: 'https://b/voice', voiceTicket: new Uint8Array([1, 2]) }));
    // The next real delta is still seq 11, accepted.
    wt.push(encodeRoomEvent(joined(11, 3)));
    // A second roster at the same seq is not a duplicate to drop.
    wt.push(encodeRoomEvent({ seq: 11, kind: ROOM_EVENT_VOICE_ROSTER_UPDATED, voiceFlags: 0, voiceRoster: [] }));
    await flush();
    expect(events.map((e) => e.kind)).toEqual([
      ROOM_EVENT_VOICE_ROSTER_UPDATED,
      ROOM_EVENT_PARTICIPANT_JOINED,
      ROOM_EVENT_VOICE_ROSTER_UPDATED,
    ]);
    expect(tickets).toEqual([['https://b/voice', new Uint8Array([1, 2])]]);
    expect(commandsOf(wt).some((c) => c.kind === ROOM_COMMAND_RESYNC)).toBe(false);
    s.stop();
  });

  // R91 (docs/95 D13): VoicePrivacy takes the roster's path.
  it('VoicePrivacy is out of sequence: delivered at the current seq, twice, without a gap', async () => {
    const { s, wt, events } = await connectedVoice(true);
    wt.push(encodeRoomState(baseState({ seq: 10, caps: ROOM_CAP_VOICE })));
    wt.push(encodeRoomEvent({ seq: 10, kind: ROOM_EVENT_VOICE_PRIVACY, voicePrivacyFlags: ROOM_VOICE_PRIVACY_FLAG_PRIVATE }));
    wt.push(encodeRoomEvent(joined(11, 3)));
    wt.push(encodeRoomEvent({ seq: 11, kind: ROOM_EVENT_VOICE_PRIVACY, voicePrivacyFlags: 0 }));
    wt.push(encodeRoomEvent(joined(12, 4)));
    await flush();
    expect(events.map((e) => e.kind)).toEqual([
      ROOM_EVENT_VOICE_PRIVACY,
      ROOM_EVENT_PARTICIPANT_JOINED,
      ROOM_EVENT_VOICE_PRIVACY,
      ROOM_EVENT_PARTICIPANT_JOINED,
    ]);
    expect(commandsOf(wt).some((c) => c.kind === ROOM_COMMAND_RESYNC)).toBe(false);
    s.stop();
  });

  // R91 CL11 (docs/95 OD15): VoiceListening takes the same path.
  it('VoiceListening is out of sequence: delivered at the current seq, twice, without a gap', async () => {
    const { s, wt, events } = await connectedVoice(true);
    wt.push(encodeRoomState(baseState({ seq: 10, caps: ROOM_CAP_VOICE })));
    wt.push(encodeRoomEvent({ seq: 10, kind: ROOM_EVENT_VOICE_LISTENING, voiceListening: [3] }));
    wt.push(encodeRoomEvent(joined(11, 3)));
    wt.push(encodeRoomEvent({ seq: 11, kind: ROOM_EVENT_VOICE_LISTENING, voiceListening: [] }));
    wt.push(encodeRoomEvent(joined(12, 4)));
    await flush();
    expect(events.map((e) => e.kind)).toEqual([
      ROOM_EVENT_VOICE_LISTENING,
      ROOM_EVENT_PARTICIPANT_JOINED,
      ROOM_EVENT_VOICE_LISTENING,
      ROOM_EVENT_PARTICIPANT_JOINED,
    ]);
    expect(commandsOf(wt).some((c) => c.kind === ROOM_COMMAND_RESYNC)).toBe(false);
    s.stop();
  });

  it('a voice event past a missed delta still notes the gap', async () => {
    const { s, wt } = await connectedVoice(true);
    wt.push(encodeRoomState(baseState({ seq: 10, caps: ROOM_CAP_VOICE })));
    wt.push(encodeRoomEvent({ seq: 14, kind: ROOM_EVENT_VOICE_ROSTER_UPDATED, voiceFlags: 0, voiceRoster: [] }));
    wt.push(encodeRoomEvent({ seq: 15, kind: ROOM_EVENT_VOICE_TICKET, voiceUrl: 'https://b/v', voiceTicket: new Uint8Array([1]) }));
    await flush();
    expect(commandsOf(wt).filter((c) => c.kind === ROOM_COMMAND_RESYNC)).toHaveLength(1);
    s.stop();
  });
});

// R89 CM3/CM4 (docs/93 D3, §5.1): the hello's camera bit, the one retry
// without it against a relay older than R89, and the camera commands and
// events.
describe('RoomSession cameras', () => {
  const RELAY = 'https://relay.test:4433';

  function cameraSession(over: Partial<ConstructorParameters<typeof RoomSession>[0]> = {}) {
    const made = makeCallbacks();
    const tickets: { nonce: Uint8Array; ticket: Uint8Array }[] = [];
    const viewTickets: { ttl: number; ticket: Uint8Array }[] = [];
    const s = new RoomSession(
      {
        serverUrl: RELAY,
        target: { kind: 'join', code: 'TuhisRoom' },
        nickname: 'me',
        clientKind: ROOM_CLIENT_WEB_VIEWER,
        wantVoice: true,
        wantCamera: true,
        ...over,
      },
      {
        ...made.cb,
        onCameraTicket: (nonce, ticket) => tickets.push({ nonce, ticket }),
        onCameraViewTicket: (ttl, ticket) => viewTickets.push({ ttl, ticket }),
      },
    );
    return { s, ...made, tickets, viewTickets };
  }

  it('asks for ROOM_CAP_CAMERA beside voice', async () => {
    const { s } = cameraSession();
    await s.start();
    await flush();
    expect(parseRoomHello(fakes[0].written[0]).wantCaps).toBe(ROOM_CAP_VOICE | ROOM_CAP_CAMERA);
    s.stop();
  });

  it('a mint with cameras says cameras=1 on /room/new, and without it says nothing', async () => {
    const mint = { kind: 'mint' as const, broadcastId: 'AB2CD3', resumeTokenHex: 'a0'.repeat(16), label: 't' };
    const a = cameraSession({ target: { ...mint, cameras: true } });
    await a.s.start();
    await flush();
    expect(new URL(fakes[0].url).searchParams.get('cameras')).toBe('1');
    a.s.stop();
    const b = cameraSession({ target: mint });
    await b.s.start();
    await flush();
    expect(new URL(fakes[1].url).searchParams.has('cameras')).toBe(false);
    b.s.stop();
  });

  it('a hello refused as malformed is retried once without the camera bit, and the relay is remembered', async () => {
    const { s, cb, states } = cameraSession();
    await s.start();
    await flush();
    // The relay older than R89: "malformed RoomHello", 400.
    fakes[0].end(400, 'malformed RoomHello');
    await flush();
    expect(fakes).toHaveLength(2);
    expect(parseRoomHello(fakes[1].written[0]).wantCaps).toBe(ROOM_CAP_VOICE);
    expect(cb.onReconnecting).not.toHaveBeenCalled();
    expect(cb.onError).not.toHaveBeenCalled();
    expect(relayRefusesCameraHello(RELAY)).toBe(false); // not until the retry is answered
    fakes[1].push(encodeRoomState(baseState({ caps: ROOM_CAP_VOICE })));
    await flush();
    expect(states).toHaveLength(1);
    expect(states[0].caps & ROOM_CAP_CAMERA).toBe(0); // no camera UI in this room
    expect(relayRefusesCameraHello(RELAY)).toBe(true);
    s.stop();

    // For the life of the page: the next room session on this relay does not ask.
    const next = cameraSession();
    await next.s.start();
    await flush();
    expect(parseRoomHello(fakes[2].written[0]).wantCaps).toBe(ROOM_CAP_VOICE);
    next.s.stop();
  });

  it('the retry also runs when the browser hides the 400 (Chrome reads no close code)', async () => {
    const { s } = cameraSession();
    await s.start();
    await flush();
    fakes[0].crash();
    await flush();
    await vi.advanceTimersByTimeAsync(300); // the close-info grace
    expect(fakes).toHaveLength(2);
    expect(parseRoomHello(fakes[1].written[0]).wantCaps).toBe(ROOM_CAP_VOICE);
    s.stop();
  });

  // A single unexplained close is not proof: a transient drop on the first
  // connect must not make the relay cameraless for the page.
  it('one unexplained close on the first connect is not remembered: the next session offers the bit again', async () => {
    const { s, states } = cameraSession();
    await s.start();
    await flush();
    fakes[0].crash();
    await vi.advanceTimersByTimeAsync(300);
    expect(fakes).toHaveLength(2);
    expect(parseRoomHello(fakes[1].written[0]).wantCaps).toBe(ROOM_CAP_VOICE);
    fakes[1].push(encodeRoomState(baseState({ caps: ROOM_CAP_VOICE })));
    await flush();
    expect(states).toHaveLength(1);
    expect(relayRefusesCameraHello(RELAY)).toBe(false);
    s.stop();

    const next = cameraSession();
    await next.s.start();
    await flush();
    expect(parseRoomHello(fakes[2].written[0]).wantCaps).toBe(ROOM_CAP_VOICE | ROOM_CAP_CAMERA);
    next.s.stop();
  });

  it('a reconnect offers the bit again, and the second unexplained refusal is remembered', async () => {
    const { s, cb, states } = cameraSession();
    await s.start();
    await flush();
    fakes[0].crash();
    await vi.advanceTimersByTimeAsync(300);
    fakes[1].push(encodeRoomState(baseState({ caps: ROOM_CAP_VOICE })));
    await flush();
    // The session drops; the reconnect asks for cameras again.
    fakes[1].end(CLOSE_CODE_SERVER_DRAINING);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fakes).toHaveLength(3);
    expect(parseRoomHello(fakes[2].written[0]).wantCaps).toBe(ROOM_CAP_VOICE | ROOM_CAP_CAMERA);
    // Refused the same way again: the next dial goes without the bit.
    fakes[2].crash();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fakes).toHaveLength(4);
    expect(parseRoomHello(fakes[3].written[0]).wantCaps).toBe(ROOM_CAP_VOICE);
    fakes[3].push(encodeRoomState(baseState({ caps: ROOM_CAP_VOICE, seq: 11 })));
    await flush();
    expect(states).toHaveLength(2);
    expect(cb.onError).not.toHaveBeenCalled();
    expect(relayRefusesCameraHello(RELAY)).toBe(true);
    s.stop();
  });

  it('a second refusal is not retried, and the relay is not marked', async () => {
    const { s, cb } = cameraSession();
    await s.start();
    await flush();
    fakes[0].end(400, 'malformed RoomHello');
    await flush();
    fakes[1].end(400, 'malformed RoomHello');
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fakes).toHaveLength(2);
    expect(cb.onError).toHaveBeenCalledTimes(1);
    expect((vi.mocked(cb.onError).mock.calls[0][0] as RoomConnectError).kind).toBe('refused');
    expect(cb.onReconnecting).not.toHaveBeenCalled();
    expect(relayRefusesCameraHello(RELAY)).toBe(false);
    expect(fakes.every((f) => f.closeCalls > 0)).toBe(true);
  });

  it('a status the relay closed with on purpose is not a hello refusal', async () => {
    const { s, cb } = cameraSession();
    await s.start();
    await flush();
    fakes[0].end(404, 'room ended');
    await flush();
    expect(fakes).toHaveLength(1);
    expect((vi.mocked(cb.onError).mock.calls[0][0] as RoomConnectError).kind).toBe('notFound');
  });

  it('a relay that answered the camera bit is reconnected to with it, never retried without', async () => {
    const { s } = cameraSession();
    await s.start();
    await flush();
    fakes[0].push(encodeRoomState(baseState({ caps: ROOM_CAP_CAMERA })));
    await flush();
    fakes[0].end(CLOSE_CODE_SERVER_DRAINING);
    await flush();
    expect(parseRoomHello(fakes[1].written[0]).wantCaps).toBe(ROOM_CAP_VOICE | ROOM_CAP_CAMERA);
    // The reconnect dies before its state: the ladder, with the bit kept.
    fakes[1].crash();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fakes.length).toBeGreaterThanOrEqual(3);
    expect(parseRoomHello(fakes[2].written[0]).wantCaps).toBe(ROOM_CAP_VOICE | ROOM_CAP_CAMERA);
    expect(relayRefusesCameraHello(RELAY)).toBe(false);
    s.stop();
  });

  it('stop() during the retry dial leaves no session behind', async () => {
    const { s, cb } = cameraSession();
    await s.start();
    await flush();
    holdStream = true;
    fakes[0].end(400);
    await flush();
    expect(fakes).toHaveLength(2);
    s.stop();
    releaseStream();
    await flush();
    expect(fakes[1].closeCalls).toBeGreaterThan(0);
    expect(cb.onError).not.toHaveBeenCalled();
  });

  it('the camera commands are written only once joined', async () => {
    const { s } = cameraSession();
    await s.start();
    await flush();
    const wt = fakes[0];
    expect(s.sendCameraStart()).toBe(false);
    expect(s.sendCameraWatch()).toBe(false);
    wt.push(encodeRoomState(baseState({ caps: ROOM_CAP_CAMERA })));
    await flush();
    const nonce = new Uint8Array(16).fill(7);
    expect(s.sendCameraStart()).toBe(true);
    expect(s.sendCameraAttach('AB2CD3', 'a0'.repeat(16), nonce)).toBe(true);
    expect(s.sendCameraWatch()).toBe(true);
    expect(s.sendCameraStop()).toBe(true);
    await flush();
    const cmds = commandsOf(wt);
    expect(cmds.map((c) => c.kind)).toEqual([
      ROOM_COMMAND_CAMERA_START,
      ROOM_COMMAND_CAMERA_ATTACH,
      ROOM_COMMAND_CAMERA_WATCH,
      ROOM_COMMAND_CAMERA_STOP,
    ]);
    const attach = cmds[1];
    if (attach.kind !== ROOM_COMMAND_CAMERA_ATTACH) throw new Error('not an attach');
    expect(attach.broadcastId).toBe('AB2CD3');
    expect(attach.cameraNonce).toEqual(nonce);
    s.stop();
    expect(s.sendCameraStart()).toBe(false);
  });

  it('camera events are out of sequence: the tickets and the roster arrive, the seq does not move', async () => {
    const { s, events, tickets, viewTickets } = cameraSession();
    await s.start();
    await flush();
    const wt = fakes[0];
    wt.push(encodeRoomState(baseState({ seq: 10, caps: ROOM_CAP_CAMERA })));
    wt.push(
      encodeRoomEvent({
        seq: 10,
        kind: ROOM_EVENT_CAMERA_ROSTER_UPDATED,
        cameras: [{ participantId: 2, broadcastId: 'AB2CD3', live: true }],
        streamOwners: [{ broadcastId: 'ZZ2CD3', participantId: 4 }],
      }),
    );
    wt.push(
      encodeRoomEvent({
        seq: 10,
        kind: ROOM_EVENT_CAMERA_TICKET,
        cameraNonce: new Uint8Array(16).fill(1),
        cameraTicket: new Uint8Array([1, 2, 3]),
      }),
    );
    wt.push(
      encodeRoomEvent({
        seq: 10,
        kind: ROOM_EVENT_CAMERA_VIEW_TICKET,
        cameraViewTicket: new Uint8Array([9]),
        cameraViewTtlMillis: 60000,
      }),
    );
    wt.push(encodeRoomEvent(joined(11, 3)));
    await flush();
    expect(events.map((e) => e.kind)).toEqual([ROOM_EVENT_CAMERA_ROSTER_UPDATED, ROOM_EVENT_PARTICIPANT_JOINED]);
    expect(tickets).toEqual([{ nonce: new Uint8Array(16).fill(1), ticket: new Uint8Array([1, 2, 3]) }]);
    expect(viewTickets).toEqual([{ ttl: 60000, ticket: new Uint8Array([9]) }]);
    expect(commandsOf(wt).some((c) => c.kind === ROOM_COMMAND_RESYNC)).toBe(false);
    s.stop();
  });
});

// R91 (docs/95 D2, D5): a call is minted with no broadcast.
describe('RoomSession call mint', () => {
  it('a call dials /room/new?call=1 with the name, then becomes a join holding the creator token', async () => {
    const { cb, states } = makeCallbacks();
    const s = new RoomSession(
      { serverUrl: 'https://relay.test:4433/', target: { kind: 'call' }, nickname: 'tuhis', clientKind: ROOM_CLIENT_WEB_VIEWER },
      cb,
    );
    await s.start();
    await flush();
    expect(fakes[0].url).toBe('https://relay.test:4433/room/new?name=tuhis&call=1');
    const token = new Uint8Array(16).map((_, i) => i);
    fakes[0].push(
      encodeRoomState(
        baseState({ flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR, code: '5UP4XW', creatorToken: token }),
      ),
    );
    await flush();
    expect(states).toHaveLength(1);
    expect(s.code).toBe('5UP4XW');

    // A reconnect dials the call's code with the creator token: no second mint.
    fakes[0].crash();
    await flush();
    await vi.advanceTimersByTimeAsync(ABRUPT_DROP_RETRY_DELAY_MS);
    await flush();
    expect(fakes).toHaveLength(2);
    expect(fakes[1].url).toBe('https://relay.test:4433/room/5UP4XW?name=tuhis&creator=000102030405060708090a0b0c0d0e0f');
    s.stop();
  });

  it('carries the publish secret as secret= and the create secret as create=, and lr=1 like every dial', async () => {
    const { cb } = makeCallbacks();
    const s = new RoomSession(
      {
        serverUrl: 'https://relay.test:4433',
        target: { kind: 'call', publishSecret: 'p s', createSecret: 'c&s' },
        nickname: '',
        clientKind: ROOM_CLIENT_WEB_VIEWER,
        followOffers: true,
      },
      cb,
    );
    await s.start();
    await flush();
    expect(fakes[0].url).toBe('https://relay.test:4433/room/new?lr=1&call=1&secret=p+s&create=c%26s');
    s.stop();
  });

  it('never sends a broadcast, a resume token or a label', async () => {
    const { cb } = makeCallbacks();
    const s = new RoomSession(
      {
        serverUrl: 'https://relay.test:4433',
        target: { kind: 'call' },
        nickname: 'tuhis',
        clientKind: ROOM_CLIENT_WEB_VIEWER,
        proof: { broadcastId: 'AB2CD3', resumeTokenHex: 'a0'.repeat(16) },
      },
      cb,
    );
    await s.start();
    await flush();
    const q = new URL(fakes[0].url).searchParams;
    expect([...q.keys()].sort()).toEqual(['call', 'name']);
    s.stop();
  });

  it('a refused mint is a "refused" failure: the browser hides whether it was 404 or 429', async () => {
    refuseNext = true;
    const { cb } = makeCallbacks();
    const s = new RoomSession(
      { serverUrl: 'https://relay.test:4433', target: { kind: 'call' }, nickname: 'tuhis', clientKind: ROOM_CLIENT_WEB_VIEWER },
      cb,
    );
    const err = await s.start().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RoomConnectError);
    expect((err as RoomConnectError).kind).toBe('refused');
    expect(fakes).toHaveLength(1);
  });
});

// ---- R100 (docs/103 D3, D4) -------------------------------------------------

describe('R100 report and the relay identity', () => {
  function session(extra: Partial<RoomSessionCallbacks> = {}) {
    const { cb, events } = makeCallbacks();
    const s = new RoomSession(
      { serverUrl: 'https://relay.test:4433', target: { kind: 'join', code: 'TuhisRoom' }, nickname: 'me', clientKind: ROOM_CLIENT_WEB_VIEWER },
      { ...cb, ...extra },
    );
    return { s, events };
  }

  it('hands the RelayIdentity on its own uni stream to onRelayIdentity, without onLocalRelay', async () => {
    const seen: RelayIdentityMessage[] = [];
    const { s } = session({ onRelayIdentity: (id) => seen.push(id) });
    await s.start();
    await flush();
    fakes[0].pushUni(
      encodeRelayIdentity({ serverVersion: '1.2.3', name: 'Tuhis', notices: RELAY_NOTICE_REPORTS, termsUrl: 'https://gawk.test/#/terms' }),
    );
    await flush();
    expect(seen).toHaveLength(1);
    expect(relayTakesReports(seen[0])).toBe(true);
    expect(seen[0].termsUrl).toBe('https://gawk.test/#/terms');
    s.stop();
  });

  // R100 (docs/103 D18): StreamOwners carries the current seq without
  // advancing it, right behind the RoomState; it must reach onEvent, and
  // leave the next delta in sequence.
  it('hands on the out-of-sequence StreamOwners event at the current seq', async () => {
    const { s, events } = session();
    await s.start();
    await flush();
    fakes[0].push(encodeRoomState(baseState()));
    await flush();
    const owners = [{ broadcastId: 'ABCDEF', participantId: 5 }];
    fakes[0].push(encodeRoomEvent({ seq: 10, kind: ROOM_EVENT_STREAM_OWNERS, streamOwners: owners }));
    await flush();
    expect(events).toContainEqual({ seq: 10, kind: ROOM_EVENT_STREAM_OWNERS, streamOwners: owners });
    fakes[0].push(encodeRoomEvent(joined(11, 9)));
    await flush();
    expect(commandsOf(fakes[0]).some((c) => c.kind === ROOM_COMMAND_RESYNC)).toBe(false);
    s.stop();
  });

  it('sends a Report command with its ID, and the out-of-sequence ack goes to onReportAck only', async () => {
    const acks: number[] = [];
    const { s, events } = session({ onReportAck: (id) => acks.push(id) });
    await s.start();
    await flush();
    // Not joined yet: nothing to carry it.
    expect(s.sendReport(7, REPORT_CATEGORY_SPAM, { kind: REPORT_TARGET_PERSON, participantId: 5 }, 'hi')).toBe(false);
    fakes[0].push(encodeRoomState(baseState()));
    await flush();
    expect(s.sendReport(7, REPORT_CATEGORY_SPAM, { kind: REPORT_TARGET_PERSON, participantId: 5 }, 'hi')).toBe(true);
    await flush();
    const cmd = commandsOf(fakes[0]).find((c) => c.kind === ROOM_COMMAND_REPORT);
    expect(cmd).toEqual({
      kind: ROOM_COMMAND_REPORT,
      reportId: 7,
      category: REPORT_CATEGORY_SPAM,
      target: { kind: REPORT_TARGET_PERSON, participantId: 5 },
      note: 'hi',
    });
    const before = events.length;
    // The ack carries the current seq without advancing it.
    fakes[0].push(encodeRoomEvent({ seq: 10, kind: ROOM_EVENT_REPORT_ACK, reportId: 7 }));
    await flush();
    expect(acks).toEqual([7]);
    expect(events.length).toBe(before);
    // The next delta is still seq 11: no gap, no resync.
    fakes[0].push(encodeRoomEvent(joined(11, 9)));
    await flush();
    expect(commandsOf(fakes[0]).some((c) => c.kind === ROOM_COMMAND_RESYNC)).toBe(false);
    s.stop();
  });
});

// PresentSecret (docs/44 §4.8): the room's secret in the session we have.
describe('presentSecret', () => {
  const rejection = (reason: number): RoomEvent => ({
    seq: 10,
    kind: ROOM_EVENT_COMMAND_REJECTED,
    command: ROOM_COMMAND_PRESENT_SECRET,
    reason,
    message: '',
  });
  async function inRoom() {
    const { cb, events, states } = makeCallbacks();
    const s = new RoomSession(
      { serverUrl: 'https://relay.test:4433', target: { kind: 'join', code: 'TuhisRoom' }, nickname: 'tuhis', clientKind: ROOM_CLIENT_WEB_VIEWER },
      cb,
    );
    await s.start();
    fakes[0].push(encodeRoomState(baseState()));
    await flush();
    return { s, cb, events, states };
  }

  it('is answered by a state with ATTACH_OK, without a new dial, and a reconnect joins with it', async () => {
    const { s, states } = await inRoom();
    let got: string | null = null;
    void s.presentSecret('s3cret').then((a) => (got = a));
    await flush();
    expect(commandsOf(fakes[0])).toEqual([{ kind: ROOM_COMMAND_PRESENT_SECRET, secret: 's3cret' }]);
    // A snapshot for another reason (a resync) is no answer.
    fakes[0].push(encodeRoomState(baseState()));
    await flush();
    expect(got).toBeNull();
    fakes[0].push(encodeRoomState(baseState({ flags: ROOM_STATE_FLAG_ATTACH_OK })));
    await flush();
    expect(got).toBe('ok');
    expect(states).toHaveLength(3);
    expect(fakes).toHaveLength(1);
    fakes[0].end(CLOSE_CODE_SERVER_DRAINING, 'draining');
    await vi.advanceTimersByTimeAsync(1000);
    expect(fakes[1].url).toContain('attach=s3cret');
    s.stop();
  });

  it.each([
    [ROOM_REJECT_BAD_PROOF, 'wrong'],
    [ROOM_REJECT_UNAVAILABLE, 'unavailable'],
    [ROOM_REJECT_FORBIDDEN, 'closed'],
    [ROOM_REJECT_LIMIT, 'dial'],
    [ROOM_REJECT_UNSUPPORTED, 'dial'],
  ])('a rejection with reason %i is %s, stays out of onEvent, and is not kept for a reconnect', async (reason, want) => {
    const { s, events } = await inRoom();
    const answer = s.presentSecret('nope');
    fakes[0].push(encodeRoomEvent(rejection(reason)));
    await flush();
    expect(await answer).toBe(want);
    expect(events).toEqual([]);
    fakes[0].end(CLOSE_CODE_SERVER_DRAINING, 'draining');
    await vi.advanceTimersByTimeAsync(1000);
    expect(fakes[1].url).not.toContain('attach=');
    s.stop();
  });

  it('a dropped session, a stop or silence is no answer', async () => {
    const dropped = await inRoom();
    const a = dropped.s.presentSecret('x');
    fakes[0].end(CLOSE_CODE_SERVER_DRAINING, 'draining');
    await flush();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await a).toBe('unavailable');
    dropped.s.stop();
    fakes.length = 0;
    const stopped = await inRoom();
    const b = stopped.s.presentSecret('x');
    stopped.s.stop();
    expect(await b).toBe('unavailable');
    fakes.length = 0;
    const silent = await inRoom();
    const c = silent.s.presentSecret('x');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await c).toBe('unavailable');
    silent.s.stop();
  });

  // Answers carry no ID: they come in the order the tries were sent.
  const granted = () => encodeRoomState(baseState({ flags: ROOM_STATE_FLAG_ATTACH_OK }));
  const reconnectUrl = async () => {
    fakes[0].end(CLOSE_CODE_SERVER_DRAINING, 'draining');
    await vi.advanceTimersByTimeAsync(1000);
    return fakes[1].url;
  };

  it('a late no to an abandoned try is not the next one’s answer', async () => {
    const { s, cb } = await inRoom();
    void s.presentSecret('bad');
    const right = s.presentSecret('good');
    fakes[0].push(encodeRoomEvent(rejection(ROOM_REJECT_BAD_PROOF)));
    fakes[0].push(granted());
    await flush();
    expect(await right).toBe('ok');
    expect(cb.onSecretAccepted).toHaveBeenCalledExactlyOnceWith('good');
    expect(await reconnectUrl()).toContain('attach=good');
    s.stop();
  });

  it('a late yes to an abandoned try keeps that try’s secret, not the next one', async () => {
    const { s, cb } = await inRoom();
    void s.presentSecret('good');
    const wrong = s.presentSecret('bad');
    fakes[0].push(granted());
    fakes[0].push(encodeRoomEvent(rejection(ROOM_REJECT_BAD_PROOF)));
    await flush();
    expect(await wrong).toBe('wrong');
    expect(cb.onSecretAccepted).toHaveBeenCalledExactlyOnceWith('good');
    expect(await reconnectUrl()).toContain('attach=good');
    s.stop();
  });

  it('a yes after the wait was given up is still kept', async () => {
    const { s, cb } = await inRoom();
    const slow = s.presentSecret('good');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await slow).toBe('unavailable');
    fakes[0].push(granted());
    await flush();
    expect(cb.onSecretAccepted).toHaveBeenCalledExactlyOnceWith('good');
    expect(await reconnectUrl()).toContain('attach=good');
    s.stop();
  });

  it('a secret too long for the command goes on a dial', async () => {
    const { s } = await inRoom();
    expect(await s.presentSecret('ä'.repeat(128))).toBe('dial');
    expect(commandsOf(fakes[0])).toEqual([]);
    s.stop();
  });
});
