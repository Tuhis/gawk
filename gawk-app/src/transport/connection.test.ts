// connectWebTransport path-MTU logging. A path maxDatagramSize below the
// wire MAX_DATAGRAM_SIZE (Firefox negotiates 1024) is a *handled* condition:
// packetizeFrame sizes chunks to the actual path limit, so the log must
// describe the adaptation rather than claim chunks will be dropped.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../lib/logger';
import {
  connectWebTransport,
  DatagramSender,
  DialTimeoutError,
  DIAL_ATTEMPT_TIMEOUT_MS,
  DIAL_TIMEOUT_MS,
  hexToBytes,
  newCarrierCounters,
  openDatagramWriter,
  readServerStreams,
  webTransportInit,
  type KeyframeStreamFrame,
} from './connection';
import {
  encodeCarrierPrologue,
  encodeCarrierRecord,
  encodeStreamFrame,
  encodeTelemetryHello,
  encodeVideoChunk,
  encodeSessionClosing,
  CLOSE_CODE_BROADCAST_ENDED,
  CLOSE_CODE_TERMINATED_BY_OPERATOR,
  type TelemetryHelloMessage,
} from './wire';
import {
  CAP_PARITY_CHUNKS,
  CAP_STRIPED_DELIVERY,
  encodeRelayCapabilities,
  type RelayCapabilities,
} from './parity';

function stubWebTransport(maxDatagramSize: number): void {
  vi.stubGlobal(
    'WebTransport',
    class {
      ready = Promise.resolve();
      datagrams = { maxDatagramSize };
      constructor(_url: string, _init?: WebTransportOptions) {}
    },
  );
}

const messages: string[] = [];

function loggedMessages(): string[] {
  return messages;
}

beforeEach(() => {
  messages.length = 0;
  const record = (...args: unknown[]) => {
    messages.push(String(args[0]));
  };
  vi.spyOn(log, 'info').mockImplementation(record);
  vi.spyOn(log, 'warn').mockImplementation(record);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('connectWebTransport path-MTU log', () => {
  it('describes adaptive chunk sizing (not drops) when the path max is below the wire max', async () => {
    stubWebTransport(1024);
    await connectWebTransport('https://relay.test:4433/publish');
    const messages = loggedMessages();
    expect(messages.some((m) => m.includes('chunks will be sized to the path limit'))).toBe(true);
    expect(messages.some((m) => m.includes('will be dropped'))).toBe(false);
  });

  it('stays silent about the path max when it meets the wire max', async () => {
    stubWebTransport(1200);
    await connectWebTransport('https://relay.test:4433/publish');
    expect(loggedMessages().some((m) => m.includes('maxDatagramSize') && m.includes('<'))).toBe(false);
  });
});

// A WebTransport stub whose incoming uni streams deliver the given chunk
// sequences (one inner array per stream).
function wtWithStreams(streams: Uint8Array[][]): WebTransport {
  const incoming = new ReadableStream<ReadableStream<Uint8Array>>({
    start(controller) {
      for (const chunks of streams) {
        controller.enqueue(
          new ReadableStream<Uint8Array>({
            start(inner) {
              for (const c of chunks) inner.enqueue(c);
              inner.close();
            },
          }),
        );
      }
      controller.close();
    },
  });
  return { incomingUnidirectionalStreams: incoming } as unknown as WebTransport;
}

// A WebTransport whose handshake the test settles by hand, one per
// construction, so a dial that never hears back can be scripted.
interface HandDialed {
  url: string;
  resolve: () => void;
  reject: (e: Error) => void;
  closeCalls: number;
}

function stubHandDialedWebTransport(): HandDialed[] {
  const dialed: HandDialed[] = [];
  vi.stubGlobal(
    'WebTransport',
    class {
      ready: Promise<void>;
      closed: Promise<unknown>;
      datagrams = { maxDatagramSize: 1200 };
      private handle: HandDialed;
      constructor(url: string, _init?: WebTransportOptions) {
        let resolve!: () => void;
        let reject!: (e: Error) => void;
        this.ready = new Promise<void>((res, rej) => {
          resolve = res;
          reject = rej;
        });
        // A real session's `closed` rejects when its handshake fails.
        // Deliberately not pre-caught: a refused session's `closed` rejection
        // must be handled by the dial, which is the only holder of it.
        this.closed = this.ready.then(() => new Promise(() => {}));
        this.handle = { url, resolve, reject, closeCalls: 0 };
        dialed.push(this.handle);
      }
      close() {
        this.handle.closeCalls++;
      }
    },
  );
  return dialed;
}

// The Firefox "Connecting… until reload" bug: a handshake that never settles
// held the session (and the tile) in connecting forever. The dial now gives
// each attempt DIAL_ATTEMPT_TIMEOUT_MS and starts over on a fresh session,
// like the desktop engine's DIAL_ATTEMPT_TIMEOUT.
describe('connectWebTransport unanswered handshakes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('abandons an unanswered attempt and connects on a fresh session', async () => {
    const dialed = stubHandDialedWebTransport();
    let connected: WebTransport | null = null;
    void connectWebTransport('https://relay.test:4433/subscribe/ABCDEF').then((wt) => (connected = wt));

    await vi.advanceTimersByTimeAsync(DIAL_ATTEMPT_TIMEOUT_MS - 1);
    expect(dialed).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(dialed).toHaveLength(2);
    expect(dialed[0].closeCalls).toBe(1);
    expect(dialed[1].url).toBe(dialed[0].url);

    dialed[1].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(connected).not.toBeNull();
    expect(dialed[1].closeCalls).toBe(0);
  });

  it('gives up with a DialTimeoutError once the whole budget is spent', async () => {
    const dialed = stubHandDialedWebTransport();
    const result = connectWebTransport('https://relay.test:4433/subscribe/ABCDEF').catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(DIAL_TIMEOUT_MS);
    const err = await result;
    expect(err).toBeInstanceOf(DialTimeoutError);
    expect(dialed).toHaveLength(DIAL_TIMEOUT_MS / DIAL_ATTEMPT_TIMEOUT_MS);
    expect(dialed.every((d) => d.closeCalls === 1)).toBe(true);
  });

  // Review of #965 round 1, finding 8: a room URL carries credentials in its
  // query (pass=, creator=, attach=). Neither the retry log nor the timeout
  // error, which reaches the room's log and its error text, may carry them.
  it('never logs or reports the query of a dial URL', async () => {
    stubHandDialedWebTransport();
    const secret = 'deadbeefdeadbeefdeadbeefdeadbeef';
    const result = connectWebTransport(`https://relay.test:4433/room/k7m2qx?pass=${secret}&creator=${secret}`).catch(
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(DIAL_TIMEOUT_MS);
    const err = (await result) as Error;
    expect(err).toBeInstanceOf(DialTimeoutError);
    expect(err.message).not.toContain(secret);
    expect(err.message).toContain('https://relay.test:4433/room/k7m2qx');
    expect(messages.some((m) => m.includes('retrying'))).toBe(true);
    // And the line a successful dial logs.
    const dialed = stubHandDialedWebTransport();
    const ok = connectWebTransport(`https://relay.test:4433/room/k7m2qx?pass=${secret}`);
    dialed[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    await ok;
    expect(messages.some((m) => m.includes('WebTransport connected'))).toBe(true);
    expect(messages.filter((m) => m.includes(secret))).toEqual([]);
  });

  it('does not retry a handshake the relay refused', async () => {
    const dialed = stubHandDialedWebTransport();
    const result = connectWebTransport('https://relay.test:4433/publish').catch((e: unknown) => e);
    dialed[0].reject(new Error('WebTransport connection rejected'));

    const err = await result;
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(DialTimeoutError);
    await vi.advanceTimersByTimeAsync(DIAL_TIMEOUT_MS);
    expect(dialed).toHaveLength(1);
  });

  // A camera publish URL carries a single-use nonce (docs/93 D7): a second
  // CONNECT with it is a certain 403, so that dial is never repeated.
  it('with retry off, one unanswered attempt is the whole dial: never redialled', async () => {
    const dialed = stubHandDialedWebTransport();
    const result = connectWebTransport('https://relay.test:4433/publish?camera=ab', {}, undefined, {
      retry: false,
    }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(DIAL_ATTEMPT_TIMEOUT_MS);
    const err = await result;
    expect(err).toBeInstanceOf(DialTimeoutError);
    expect(dialed).toHaveLength(1);
    expect(dialed[0].closeCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(DIAL_TIMEOUT_MS);
    expect(dialed).toHaveLength(1);
  });

  it('an abort closes the pending handshake and dials nothing more', async () => {
    const dialed = stubHandDialedWebTransport();
    const abort = new AbortController();
    const result = connectWebTransport('https://relay.test:4433/subscribe/ABCDEF', {}, abort.signal).catch(
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(1000);
    abort.abort();

    const err = await result;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).name).toBe('AbortError');
    expect(dialed[0].closeCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(DIAL_TIMEOUT_MS);
    expect(dialed).toHaveLength(1);
  });
});

describe('readServerStreams — keyframes', () => {
  it('reports the whole StreamFrame message size as streamBytes', async () => {
    // streamBytes feeds the viewer's self-counted received bitrate; it must
    // match what the broadcaster counted when sending (msg.length: header +
    // config + payload), not just the decoded payload.
    const payload = new Uint8Array(100).fill(7);
    const msg = encodeStreamFrame({ keyframe: true, frameId: 5, timestampUs: 5000n }, new Uint8Array(0), payload);

    // One uni stream delivering the message split across two reads.
    const wt = wtWithStreams([[msg.subarray(0, 40), msg.subarray(40)]]);
    const frames: KeyframeStreamFrame[] = [];
    const counters = newCarrierCounters();
    await readServerStreams(wt, { onKeyframe: (kf) => frames.push(kf), onCarrierRecord: () => {} }, counters);

    expect(frames).toHaveLength(1);
    expect(frames[0].frameId).toBe(5);
    expect(frames[0].data).toEqual(payload);
    expect(frames[0].streamBytes).toBe(msg.length);
    expect(counters.streamsOpened).toBe(0); // keyframes are not carriers
    expect(counters.malformed).toBe(0);
  });
});

// R87 review round 2, finding 1: on a starved deep-buffer link a keyframe can
// take seconds to arrive, and only its bytes so far tell that apart from a
// broadcaster pause. They are counted as they arrive, complete or not.
describe('readServerStreams — keyframe bytes in progress (docs/91)', () => {
  it('counts every keyframe-stream byte as it is read, before the frame completes', async () => {
    const msg = encodeStreamFrame({ keyframe: true, frameId: 1, timestampUs: 0n }, new Uint8Array(0), new Uint8Array(3000).fill(7));
    const carrier = newCarrierCounters();
    const keyframes: unknown[] = [];
    // Two thirds of the message, then the stream errors: no keyframe.
    const parts = [msg.subarray(0, 1000), msg.subarray(1000, 2000)];
    const partial = new ReadableStream<Uint8Array>({
      pull(c) {
        const next = parts.shift();
        if (next) c.enqueue(next);
        else c.error(new Error('reset'));
      },
    });
    const incoming = new ReadableStream<ReadableStream<Uint8Array>>({
      start(c) {
        c.enqueue(partial);
        c.close();
      },
    });
    await readServerStreams(
      { incomingUnidirectionalStreams: incoming } as unknown as WebTransport,
      { onKeyframe: (kf) => keyframes.push(kf), onCarrierRecord: () => {} },
      carrier,
    );
    expect(keyframes).toHaveLength(0);
    expect(carrier.keyframeBytesReceived).toBe(2000);
  });
});

describe('readServerStreams — in-flight task pruning (INGEST-1)', () => {
  it('keeps the working set proportional to open streams, not session length', async () => {
    // A long mobile session accepts thousands of short-lived server streams
    // (keyframe + carrier per GOP). Each must be dropped from the in-flight
    // set the moment it settles; keeping one settled promise per stream for
    // the whole session is an unbounded slow leak that bites hours-long
    // viewers.
    const N = 40;
    const kf = () =>
      encodeStreamFrame({ keyframe: true, frameId: 1, timestampUs: 0n }, new Uint8Array(0), new Uint8Array(4).fill(1));

    let delivered = 0;
    const incoming = new ReadableStream<ReadableStream<Uint8Array>>({
      // A macrotask gap between accepts drains the microtask queue, so the
      // previously-accepted stream's task fully settles (and prunes) before
      // the next stream is accepted. The observed peak then
      // reflects true concurrency rather than timing luck.
      pull(controller) {
        return new Promise<void>((resolve) => {
          setTimeout(() => {
            if (delivered < N) {
              delivered++;
              controller.enqueue(
                new ReadableStream<Uint8Array>({
                  start(inner) {
                    inner.enqueue(kf());
                    inner.close();
                  },
                }),
              );
            } else {
              controller.close();
            }
            resolve();
          }, 0);
        });
      },
    });
    const wt = { incomingUnidirectionalStreams: incoming } as unknown as WebTransport;

    let peakInFlight = 0;
    let kfCount = 0;
    const counters = newCarrierCounters();
    await readServerStreams(
      wt,
      { onKeyframe: () => kfCount++, onCarrierRecord: () => {} },
      counters,
      undefined,
      { onInFlightChange: (n) => (peakInFlight = Math.max(peakInFlight, n)) },
    );

    // Every stream was actually read to completion...
    expect(kfCount).toBe(N);
    // ...yet the transport never held more than a couple of tasks at once.
    expect(peakInFlight).toBeLessThanOrEqual(2);
  });
});

describe('readServerStreams — reliable carriers (R19)', () => {
  const dgram = (frameId: number) =>
    encodeVideoChunk(
      { keyframe: false, frameId, chunkIndex: 0, chunkCount: 1, timestampUs: BigInt(frameId) * 1000n },
      new Uint8Array([1, 2, 3]),
    );

  function carrierChunks(dgrams: Uint8Array[]): Uint8Array {
    let out = encodeCarrierPrologue() as Uint8Array;
    for (const d of dgrams) {
      const rec = encodeCarrierRecord(d);
      const next = new Uint8Array(out.length + rec.length);
      next.set(out, 0);
      next.set(rec, out.length);
      out = next;
    }
    return out;
  }

  it('feeds each record to the datagram handler, byte-identical and in order', async () => {
    const d1 = dgram(1);
    const d2 = dgram(2);
    const stream = carrierChunks([d1, d2]);
    // Split mid-record to prove reassembly across reads.
    const wt = wtWithStreams([[stream.subarray(0, 7), stream.subarray(7)]]);

    const records: Uint8Array[] = [];
    const counters = newCarrierCounters();
    await readServerStreams(
      wt,
      { onKeyframe: () => {}, onCarrierRecord: (r) => records.push(r) },
      counters,
    );

    expect(records.map((r) => Array.from(r))).toEqual([Array.from(d1), Array.from(d2)]);
    expect(counters.streamsOpened).toBe(1);
    expect(counters.recordsReceived).toBe(2);
    expect(counters.streamsAborted).toBe(0);
    expect(counters.malformed).toBe(0);
  });

  it('dispatches interleaved keyframe and carrier streams by their kind bytes', async () => {
    const payload = new Uint8Array(10).fill(9);
    const kfMsg = encodeStreamFrame({ keyframe: true, frameId: 3, timestampUs: 0n }, new Uint8Array(0), payload);
    const d = dgram(4);
    const wt = wtWithStreams([[carrierChunks([d])], [kfMsg]]);

    const frames: KeyframeStreamFrame[] = [];
    const records: Uint8Array[] = [];
    const counters = newCarrierCounters();
    await readServerStreams(
      wt,
      { onKeyframe: (kf) => frames.push(kf), onCarrierRecord: (r) => records.push(r) },
      counters,
    );

    expect(frames).toHaveLength(1);
    expect(frames[0].frameId).toBe(3);
    expect(records).toHaveLength(1);
    expect(counters.streamsOpened).toBe(1);
  });

  it('counts a malformed record length and abandons the stream without wedging the loop', async () => {
    const bad = new Uint8Array([0x01, 0x0a, 0x00, 0x00, 0xff]); // record length 0
    const good = carrierChunks([dgram(1)]);
    const wt = wtWithStreams([[bad], [good]]);

    const records: Uint8Array[] = [];
    const counters = newCarrierCounters();
    await readServerStreams(
      wt,
      { onKeyframe: () => {}, onCarrierRecord: (r) => records.push(r) },
      counters,
    );

    expect(counters.malformed).toBe(1);
    // The healthy carrier still delivered.
    expect(records).toHaveLength(1);
    expect(counters.recordsReceived).toBe(1);
  });

  it('counts an unknown stream kind as malformed and keeps accepting', async () => {
    const unknown = new Uint8Array([0x01, 0x7f, 0xde, 0xad]);
    const good = carrierChunks([dgram(1)]);
    const wt = wtWithStreams([[unknown], [good]]);

    const counters = newCarrierCounters();
    const records: Uint8Array[] = [];
    await readServerStreams(
      wt,
      { onKeyframe: () => {}, onCarrierRecord: (r) => records.push(r) },
      counters,
    );

    expect(counters.malformed).toBe(1);
    expect(records).toHaveLength(1);
  });

  it('counts a clean EOF mid-record as malformed (relay only closes at record boundaries)', async () => {
    const truncated = carrierChunks([dgram(1)]).subarray(0, 10);
    const wt = wtWithStreams([[truncated]]);

    const counters = newCarrierCounters();
    await readServerStreams(wt, { onKeyframe: () => {}, onCarrierRecord: () => {} }, counters);

    expect(counters.streamsOpened).toBe(1);
    expect(counters.malformed).toBe(1);
    expect(counters.recordsReceived).toBe(0);
  });

  it('counts a reset carrier as aborted (the relay shedding a stalled GOP tail)', async () => {
    const d = dgram(1);
    const prefix = carrierChunks([d]);
    // Pull-based: the chunk must be consumed before the error lands
    // (controller.error discards queued chunks).
    let pulls = 0;
    const erroring = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulls++ === 0) controller.enqueue(prefix);
        else controller.error(new Error('stream reset'));
      },
    });
    const incoming = new ReadableStream<ReadableStream<Uint8Array>>({
      start(controller) {
        controller.enqueue(erroring);
        controller.close();
      },
    });
    const wt = { incomingUnidirectionalStreams: incoming } as unknown as WebTransport;

    const records: Uint8Array[] = [];
    const counters = newCarrierCounters();
    await readServerStreams(
      wt,
      { onKeyframe: () => {}, onCarrierRecord: (r) => records.push(r) },
      counters,
    );

    // Records before the reset still delivered; the reset itself is counted.
    expect(records).toHaveLength(1);
    expect(counters.streamsAborted).toBe(1);
    expect(counters.malformed).toBe(0);
  });
});

// The telemetry hello arrives as its own server uni stream, and must be
// dispatched by its wire type rather than mistaken for a keyframe or a
// carrier — the three share the same accept loop.
describe('readServerStreams — telemetry hello (R28)', () => {
  const hello = () =>
    encodeTelemetryHello({
      enabled: true,
      reportIntervalMs: 2000,
      token: '00012345000102030405060708090a0ba1a2a3a4a5a6a7a8',
      broadcastKey: '1a2b3c4d5e6f',
    });

  it('dispatches a hello to its own callback, never to the media path', async () => {
    const wt = wtWithStreams([[hello()]]);
    const hellos: TelemetryHelloMessage[] = [];
    const keyframes: KeyframeStreamFrame[] = [];
    const records: Uint8Array[] = [];
    const counters = newCarrierCounters();
    await readServerStreams(
      wt,
      {
        onKeyframe: (kf) => keyframes.push(kf),
        onCarrierRecord: (r) => records.push(r),
        onTelemetryHello: (h) => hellos.push(h),
      },
      counters,
    );

    expect(hellos).toEqual([
      {
        enabled: true,
        reportIntervalMs: 2000,
        token: '00012345000102030405060708090a0ba1a2a3a4a5a6a7a8',
        broadcastKey: '1a2b3c4d5e6f',
      },
    ]);
    expect(keyframes).toHaveLength(0);
    expect(records).toHaveLength(0);
    expect(counters.malformed).toBe(0);
    expect(counters.streamsOpened).toBe(0);
  });

  it('reassembles a hello split across reads', async () => {
    const msg = hello();
    const wt = wtWithStreams([[msg.subarray(0, 3), msg.subarray(3, 20), msg.subarray(20)]]);
    const hellos: TelemetryHelloMessage[] = [];
    await readServerStreams(
      wt,
      { onKeyframe: () => {}, onCarrierRecord: () => {}, onTelemetryHello: (h) => hellos.push(h) },
      newCarrierCounters(),
    );
    expect(hellos).toHaveLength(1);
  });

  // A viewer that does not do telemetry (or an unreadable hello) must lose
  // nothing but telemetry: the media path is untouched and the session runs on.
  it('survives a malformed hello and keeps serving keyframes', async () => {
    const truncated = hello().subarray(0, 20);
    const kf = encodeStreamFrame(
      { keyframe: true, frameId: 9, timestampUs: 900n },
      new Uint8Array(0),
      new Uint8Array(8).fill(3),
    );
    const wt = wtWithStreams([[truncated], [kf]]);
    const keyframes: KeyframeStreamFrame[] = [];
    const hellos: TelemetryHelloMessage[] = [];
    const counters = newCarrierCounters();
    await readServerStreams(
      wt,
      {
        onKeyframe: (k) => keyframes.push(k),
        onCarrierRecord: () => {},
        onTelemetryHello: (h) => hellos.push(h),
      },
      counters,
    );
    expect(hellos).toHaveLength(0);
    expect(counters.malformed).toBe(1);
    expect(keyframes).toHaveLength(1);
    expect(keyframes[0].frameId).toBe(9);
  });

  it('ignores a hello when the consumer does not do telemetry', async () => {
    const wt = wtWithStreams([[hello()]]);
    const counters = newCarrierCounters();
    await readServerStreams(wt, { onKeyframe: () => {}, onCarrierRecord: () => {} }, counters);
    expect(counters.malformed).toBe(0);
  });
});

// The relay sends RelayCapabilities on the subscribe route whenever parity is
// enabled (the fleet default), so the viewer must dispatch 0x0F rather than
// count every session's copy as a malformed stream. The capability is also
// the striping version-skew gate.
describe('readServerStreams — relay capabilities (R29/R30)', () => {
  it('dispatches capabilities to their own callback instead of counting malformed', async () => {
    const caps = encodeRelayCapabilities({
      flags: CAP_PARITY_CHUNKS | CAP_STRIPED_DELIVERY,
      parityLevel: 2,
    });
    const wt = wtWithStreams([[caps]]);
    const seen: RelayCapabilities[] = [];
    const counters = newCarrierCounters();
    await readServerStreams(
      wt,
      {
        onKeyframe: () => {},
        onCarrierRecord: () => {},
        onRelayCapabilities: (c) => seen.push(c),
      },
      counters,
    );
    expect(seen).toEqual([{ flags: CAP_PARITY_CHUNKS | CAP_STRIPED_DELIVERY, parityLevel: 2 }]);
    expect(counters.malformed).toBe(0);
  });

  it('tolerates capabilities with no callback wired (pre-R30 caller shape)', async () => {
    const caps = encodeRelayCapabilities({ flags: CAP_PARITY_CHUNKS, parityLevel: 2 });
    const wt = wtWithStreams([[caps]]);
    const counters = newCarrierCounters();
    await readServerStreams(wt, { onKeyframe: () => {}, onCarrierRecord: () => {} }, counters);
    expect(counters.malformed).toBe(0);
  });

  it('still counts a truncated capabilities stream as malformed', async () => {
    const caps = encodeRelayCapabilities({ flags: CAP_PARITY_CHUNKS, parityLevel: 2 });
    const wt = wtWithStreams([[caps.subarray(0, 4)]]);
    const seen: RelayCapabilities[] = [];
    const counters = newCarrierCounters();
    await readServerStreams(
      wt,
      { onKeyframe: () => {}, onCarrierRecord: () => {}, onRelayCapabilities: (c) => seen.push(c) },
      counters,
    );
    expect(seen).toHaveLength(0);
    expect(counters.malformed).toBe(1);
  });
});

// WebKit implements only the current-spec `datagrams.createWritable()`; the
// deprecated `datagrams.writable` attribute is absent there. A writer that
// assumes `.writable` kills a Safari broadcast at session setup ("undefined is
// not an object (evaluating 'e.datagrams.writable.getWriter')") and silently
// drops the viewer's TimeSync pings.
describe('openDatagramWriter', () => {
  function sink(): { stream: WritableStream<BufferSource>; written: Uint8Array[] } {
    const written: Uint8Array[] = [];
    const stream = new WritableStream<BufferSource>({
      write(chunk) {
        written.push(new Uint8Array(chunk as ArrayBuffer));
      },
    });
    return { stream, written };
  }

  it('uses createWritable() when datagrams.writable is absent (WebKit)', async () => {
    const { stream, written } = sink();
    const createWritable = vi.fn(() => stream);
    const wt = { datagrams: { createWritable } } as unknown as WebTransport;

    const sender = new DatagramSender(wt);
    await sender.send([new Uint8Array([1, 2, 3])], { kind: 'control' });

    expect(createWritable).toHaveBeenCalledTimes(1);
    expect(written).toEqual([new Uint8Array([1, 2, 3])]);
  });

  it('keeps using datagrams.writable where it exists (Chromium, Firefox)', () => {
    const { stream } = sink();
    const createWritable = vi.fn(() => sink().stream);
    const wt = { datagrams: { writable: stream, createWritable } } as unknown as WebTransport;

    expect(openDatagramWriter(wt)).not.toBeNull();
    expect(createWritable).not.toHaveBeenCalled();
    expect(stream.locked).toBe(true);
  });

  it('returns null when neither exists', () => {
    expect(openDatagramWriter({ datagrams: {} } as unknown as WebTransport)).toBeNull();
    expect(openDatagramWriter({} as unknown as WebTransport)).toBeNull();
  });
});

// The relay's in-band close notice. Chrome never reads a
// webtransport-go close code, so this stream is how a viewer learns its
// broadcast ended (4000) or was killed (4006) rather than merely dropped.
describe('readServerStreams — session closing notice (R57)', () => {
  it('dispatches the notice code to its own callback, never to the media path', async () => {
    const wt = wtWithStreams([[encodeSessionClosing(CLOSE_CODE_TERMINATED_BY_OPERATOR)]]);
    const seen: number[] = [];
    const counters = newCarrierCounters();
    await readServerStreams(
      wt,
      { onKeyframe: () => { throw new Error('not a keyframe'); }, onCarrierRecord: () => {}, onSessionClosing: (c) => seen.push(c) },
      counters,
    );
    expect(seen).toEqual([CLOSE_CODE_TERMINATED_BY_OPERATOR]);
    expect(counters.malformed).toBe(0);
  });

  it('counts a malformed notice and keeps going', async () => {
    const bad = encodeSessionClosing(CLOSE_CODE_BROADCAST_ENDED).subarray(0, 5);
    const wt = wtWithStreams([[bad]]);
    const seen: number[] = [];
    const counters = newCarrierCounters();
    await readServerStreams(wt, { onKeyframe: () => {}, onCarrierRecord: () => {}, onSessionClosing: (c) => seen.push(c) }, counters);
    expect(seen).toHaveLength(0);
    expect(counters.malformed).toBe(1);
  });
});

// R74 (docs/76 §6.1 item 3): a PoP's pinned certificate rotates with an
// overlap, and the client pins both the current and the next hash, so a
// session dials whichever the relay presents.
describe('webTransportInit certificate pins (R74)', () => {
  const H1 = '11'.repeat(32);
  const H2 = 'ab'.repeat(32);
  const bytes = (hex: string) => Array.from(hexToBytes(hex));
  const pinned = (init: WebTransportOptions) =>
    (init.serverCertificateHashes ?? []).map((h) => ({
      algorithm: h.algorithm,
      value: Array.from(h.value as Uint8Array),
    }));

  it('pins nothing without a hash', () => {
    expect(webTransportInit({}).serverCertificateHashes).toBeUndefined();
    expect(webTransportInit({ certHashHex: ' ' }).serverCertificateHashes).toBeUndefined();
    expect(webTransportInit({ certHashes: [] }).serverCertificateHashes).toBeUndefined();
  });

  it('pins one hash, as before', () => {
    expect(pinned(webTransportInit({ certHashHex: H1 }))).toEqual([{ algorithm: 'sha-256', value: bytes(H1) }]);
  });

  it('pins two hashes from a list', () => {
    expect(pinned(webTransportInit({ certHashes: [H1, H2] }))).toEqual([
      { algorithm: 'sha-256', value: bytes(H1) },
      { algorithm: 'sha-256', value: bytes(H2) },
    ]);
  });

  it('pins two comma-separated hashes from certHashHex (the store’s joined form)', () => {
    expect(pinned(webTransportInit({ certHashHex: `${H1}, ${H2}` }))).toEqual([
      { algorithm: 'sha-256', value: bytes(H1) },
      { algorithm: 'sha-256', value: bytes(H2) },
    ]);
  });

  it('merges both fields without repeats', () => {
    expect(pinned(webTransportInit({ certHashHex: H1, certHashes: [H1, H2] }))).toEqual([
      { algorithm: 'sha-256', value: bytes(H1) },
      { algorithm: 'sha-256', value: bytes(H2) },
    ]);
  });
});
