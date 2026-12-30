// R97 (docs/100 AJ5-AJ7, AJ11): the room control session's half of Ask to
// join and the desktop share, against the scripted WebTransport the main
// suite uses: `ask=1` on the mint, the pass as a grant, ROOM_CAP_ASK in the
// hello and its once-only retry, the admission and share events out of
// sequence (the two credentials to their own callbacks), the six commands,
// and a removal ending the session for good.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RoomSession,
  relayRefusesAskHello,
  resetCameraHelloMemoryForTest,
  type RoomSessionCallbacks,
} from './room-session';
import {
  CLOSE_CODE_ROOM_REMOVED,
  CLOSE_CODE_SERVER_DRAINING,
  ROOM_ASK_FLAG_KEEPER,
  ROOM_ASK_FLAG_ON,
  ROOM_CAP_ASK,
  ROOM_CAP_CAMERA,
  ROOM_CAP_VOICE,
  ROOM_CLIENT_WEB_VIEWER,
  ROOM_COMMAND_ADMIT,
  ROOM_COMMAND_CLAIM_SHARE,
  ROOM_COMMAND_DECLINE,
  ROOM_COMMAND_REMOVE,
  ROOM_COMMAND_SET_ASK_TO_JOIN,
  ROOM_COMMAND_SHARE_HANDOFF,
  ROOM_EVENT_ASK_TO_JOIN,
  ROOM_EVENT_COMPANION_KEY,
  ROOM_EVENT_KNOCK_ANSWERED,
  ROOM_EVENT_KNOCK_QUEUE,
  ROOM_EVENT_PARTICIPANT_JOINED,
  ROOM_EVENT_PASS,
  ROOM_EVENT_REMOVED,
  ROOM_EVENT_SHARE_ENDED,
  ROOM_EVENT_SHARE_HANDOFF,
  ROOM_KNOCK_OUTCOME_LET_IN,
  ROOM_SHARE_ENDED_TO_DESKTOP,
  RoomRecordReader,
  TYPE_ROOM_COMMAND,
  TYPE_ROOM_HELLO,
  encodeRoomEvent,
  encodeRoomRecord,
  encodeRoomState,
  parseRoomCommand,
  parseRoomHello,
  type RoomEvent,
  type RoomState,
} from './wire';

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
void releaseStream; // the shared harness's hook; this suite never holds a stream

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


const PASS = Uint8Array.from({ length: 16 }, (_, i) => 0xa0 + i);
const PASS_HEX = Array.from(PASS, (b) => b.toString(16).padStart(2, '0')).join('');

function joinSession(over: Partial<ConstructorParameters<typeof RoomSession>[0]> = {}) {
  const c = makeCallbacks();
  const onPass = vi.fn();
  const onShareHandoff = vi.fn();
  const onRemoved = vi.fn();
  const s = new RoomSession(
    {
      serverUrl: 'https://relay.test:4433',
      target: { kind: 'join', code: 'TuhisRoom' },
      nickname: 'me',
      clientKind: ROOM_CLIENT_WEB_VIEWER,
      ...over,
    },
    { ...c.cb, onPass, onShareHandoff, onRemoved },
  );
  return { s, ...c, onPass, onShareHandoff, onRemoved };
}

describe('R97: dialing', () => {
  it('mints a call that asks with ask=1, and one that does not without it', async () => {
    const a = joinSession({ target: { kind: 'call', ask: true } });
    await a.s.start();
    expect(new URL(fakes[0].url).searchParams.get('ask')).toBe('1');
    expect(new URL(fakes[0].url).searchParams.get('call')).toBe('1');
    const b = joinSession({ target: { kind: 'call' } });
    await b.s.start();
    expect(new URL(fakes[1].url).searchParams.has('ask')).toBe(false);
  });

  it('presents a pass grant as pass=', async () => {
    const { s } = joinSession({ grant: { kind: 'pass', passHex: PASS_HEX } });
    await s.start();
    expect(new URL(fakes[0].url).searchParams.get('pass')).toBe(PASS_HEX);
    expect(new URL(fakes[0].url).searchParams.has('creator')).toBe(false);
  });

  it('asks for ROOM_CAP_ASK in the hello only when told to', async () => {
    const a = joinSession({ wantVoice: true, wantCamera: true, wantAsk: true });
    await a.s.start();
    const hello = fakes[0].written.find((r) => r[1] === TYPE_ROOM_HELLO)!;
    expect(parseRoomHello(hello).wantCaps).toBe(ROOM_CAP_VOICE | ROOM_CAP_CAMERA | ROOM_CAP_ASK);
    const b = joinSession({ wantVoice: true, wantCamera: true });
    await b.s.start();
    expect(parseRoomHello(fakes[1].written[0]).wantCaps).toBe(ROOM_CAP_VOICE | ROOM_CAP_CAMERA);
  });

  it('a relay that refuses the hello with the ask bit is dialled once more without it (docs/100 D11)', async () => {
    const { s, states, cb } = joinSession({ wantVoice: true, wantCamera: true, wantAsk: true });
    await s.start();
    fakes[0].end(400, 'malformed RoomHello');
    await flush();
    await vi.advanceTimersByTimeAsync(300);
    expect(fakes).toHaveLength(2);
    // The ask bit goes first; the camera bit stays.
    expect(parseRoomHello(fakes[1].written[0]).wantCaps).toBe(ROOM_CAP_VOICE | ROOM_CAP_CAMERA);
    fakes[1].push(encodeRoomState(baseState({ caps: ROOM_CAP_CAMERA })));
    await flush();
    expect(states).toHaveLength(1);
    expect(cb.onError).not.toHaveBeenCalled();
    // A readable 400 is certain: the page remembers it.
    expect(relayRefusesAskHello('https://relay.test:4433')).toBe(true);
  });
});

describe('R97: events', () => {
  async function joinedSession() {
    const j = joinSession({ wantAsk: true, wantCamera: true });
    await j.s.start();
    fakes[0].push(encodeRoomState(baseState({ caps: ROOM_CAP_CAMERA | ROOM_CAP_ASK })));
    await flush();
    return j;
  }

  it('delivers the admission events out of sequence and keeps the sequence where it was', async () => {
    const { events } = await joinedSession();
    const w = fakes[0];
    w.push(encodeRoomEvent({ seq: 10, kind: ROOM_EVENT_ASK_TO_JOIN, askFlags: ROOM_ASK_FLAG_ON | ROOM_ASK_FLAG_KEEPER }));
    w.push(
      encodeRoomEvent({
        seq: 10,
        kind: ROOM_EVENT_KNOCK_QUEUE,
        knocks: [{ knockId: 3, flags: 0, waited: 4, nickname: 'Mikko' }],
      }),
    );
    w.push(encodeRoomEvent({ seq: 10, kind: ROOM_EVENT_KNOCK_ANSWERED, knockId: 3, knockOutcome: ROOM_KNOCK_OUTCOME_LET_IN, knockBy: 2 }));
    w.push(encodeRoomEvent({ seq: 10, kind: ROOM_EVENT_SHARE_ENDED, reason: ROOM_SHARE_ENDED_TO_DESKTOP }));
    // The next real delta is still 11: nothing above took a number.
    w.push(
      encodeRoomEvent({
        seq: 11,
        kind: ROOM_EVENT_PARTICIPANT_JOINED,
        participant: { id: 5, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname: 'Mikko', identity: '' },
      }),
    );
    await flush();
    expect(events.map((e) => e.kind)).toEqual([
      ROOM_EVENT_ASK_TO_JOIN,
      ROOM_EVENT_KNOCK_QUEUE,
      ROOM_EVENT_KNOCK_ANSWERED,
      ROOM_EVENT_SHARE_ENDED,
      ROOM_EVENT_PARTICIPANT_JOINED,
    ]);
    expect(commandsOf(w)).toEqual([]); // no resync was asked for
  });

  it('hands the pass to onPass, never to onEvent, and presents it on its own reconnect (a 4002 drain)', async () => {
    const { events, onPass } = await joinedSession();
    fakes[0].push(encodeRoomEvent({ seq: 10, kind: ROOM_EVENT_PASS, pass: PASS }));
    await flush();
    expect(onPass).toHaveBeenCalledTimes(1);
    expect(Array.from(onPass.mock.calls[0][0] as Uint8Array)).toEqual(Array.from(PASS));
    expect(events).toEqual([]);
    fakes[0].end(CLOSE_CODE_SERVER_DRAINING, 'drain');
    await flush();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fakes.length).toBeGreaterThan(1);
    expect(new URL(fakes[fakes.length - 1].url).searchParams.get('pass')).toBe(PASS_HEX);
  });

  it('never trades a creator token for a pass', async () => {
    const j = joinSession({ grant: { kind: 'creator', tokenHex: 'ab'.repeat(16) } });
    await j.s.start();
    fakes[0].push(encodeRoomState(baseState()));
    fakes[0].push(encodeRoomEvent({ seq: 10, kind: ROOM_EVENT_PASS, pass: PASS }));
    await flush();
    fakes[0].end(CLOSE_CODE_SERVER_DRAINING, 'drain');
    await flush();
    await vi.advanceTimersByTimeAsync(1000);
    const url = new URL(fakes[fakes.length - 1].url);
    expect(url.searchParams.get('creator')).toBe('ab'.repeat(16));
    expect(url.searchParams.has('pass')).toBe(false);
  });

  it('hands the share ticket and claim key to onShareHandoff, and drops a companion key', async () => {
    const { events, onShareHandoff } = await joinedSession();
    const ticket = new Uint8Array([9, 8, 7]);
    const claim = new Uint8Array(16).fill(5);
    fakes[0].push(encodeRoomEvent({ seq: 10, kind: ROOM_EVENT_SHARE_HANDOFF, shareTicket: ticket, shareClaimKey: claim }));
    fakes[0].push(encodeRoomEvent({ seq: 10, kind: ROOM_EVENT_COMPANION_KEY, companionKey: new Uint8Array(16) }));
    await flush();
    expect(onShareHandoff).toHaveBeenCalledTimes(1);
    expect(Array.from(onShareHandoff.mock.calls[0][0] as Uint8Array)).toEqual([9, 8, 7]);
    expect(Array.from(onShareHandoff.mock.calls[0][1] as Uint8Array)).toEqual(Array.from(claim));
    expect(events).toEqual([]);
  });

  it('a Removed record ends the session for good, whatever close follows (Chrome never reads 4021)', async () => {
    const { onRemoved, cb, events } = await joinedSession();
    fakes[0].push(encodeRoomEvent({ seq: 10, kind: ROOM_EVENT_REMOVED }));
    await flush();
    expect(events.map((e) => e.kind)).toEqual([ROOM_EVENT_REMOVED]);
    fakes[0].crash();
    await flush();
    await vi.advanceTimersByTimeAsync(5000);
    expect(onRemoved).toHaveBeenCalledTimes(1);
    expect(cb.onReconnecting).not.toHaveBeenCalled();
    expect(cb.onEnded).not.toHaveBeenCalled();
    expect(fakes).toHaveLength(1);
  });

  it('a 4021 close alone is the removal too, and never reconnects', async () => {
    const { onRemoved, cb } = await joinedSession();
    fakes[0].end(CLOSE_CODE_ROOM_REMOVED, 'removed');
    await flush();
    await vi.advanceTimersByTimeAsync(5000);
    expect(onRemoved).toHaveBeenCalledTimes(1);
    expect(cb.onReconnecting).not.toHaveBeenCalled();
    expect(fakes).toHaveLength(1);
  });
});

describe('R97: commands', () => {
  it('sends Admit, Decline, SetAskToJoin, Remove, ShareHandoff and ClaimShare once joined, and nothing before', async () => {
    const { s } = joinSession();
    await s.start();
    expect(s.sendAdmit(3)).toBe(false);
    fakes[0].push(encodeRoomState(baseState()));
    await flush();
    const claim = new Uint8Array(16).fill(1);
    expect(s.sendAdmit(3)).toBe(true);
    expect(s.sendAdmit(0)).toBe(true);
    expect(s.sendDecline(4)).toBe(true);
    expect(s.sendSetAskToJoin(true)).toBe(true);
    expect(s.sendSetAskToJoin(false)).toBe(true);
    expect(s.sendRemove(7)).toBe(true);
    expect(s.sendShareHandoff()).toBe(true);
    expect(s.sendClaimShare(claim)).toBe(true);
    await flush();
    const cmds = commandsOf(fakes[0]);
    expect(cmds).toEqual([
      { kind: ROOM_COMMAND_ADMIT, knockId: 3 },
      { kind: ROOM_COMMAND_ADMIT, knockId: 0 },
      { kind: ROOM_COMMAND_DECLINE, knockId: 4 },
      { kind: ROOM_COMMAND_SET_ASK_TO_JOIN, askFlags: ROOM_ASK_FLAG_ON },
      { kind: ROOM_COMMAND_SET_ASK_TO_JOIN, askFlags: 0 },
      { kind: ROOM_COMMAND_REMOVE, participantId: 7 },
      { kind: ROOM_COMMAND_SHARE_HANDOFF },
      { kind: ROOM_COMMAND_CLAIM_SHARE, claimKey: claim },
    ]);
  });
});
