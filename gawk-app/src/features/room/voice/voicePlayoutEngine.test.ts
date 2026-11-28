// The main thread's half of the playout worklet (docs/94 D11, D13): frames
// to the node, the speaker set, speaking indicators, and the fallback.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoiceFrameHeader } from '../../../transport/wire';
import { SPEAKING_HOLD_MS } from './speaking';
import { MAX_VOICE_SPEAKERS, SPEAKER_IDLE_RELEASE_MS, type VoicePlaybackLike } from './voicePlayback';
import type { PlayoutWorkletCommand } from './voicePlayout';
import { VoicePlayout, type PlayoutNode } from './voicePlayoutEngine';

interface FakeNode extends PlayoutNode {
  posted: PlayoutWorkletCommand[];
  transfers: (Transferable[] | undefined)[];
  closed: boolean;
  isRunning: boolean;
  throwOnPost: boolean;
}

function fakeNode(): FakeNode {
  const n: FakeNode = {
    posted: [],
    transfers: [],
    closed: false,
    isRunning: true,
    throwOnPost: false,
    onEvent: null,
    post(cmd, transfer) {
      if (this.throwOnPost) throw new Error('port closed');
      this.posted.push(cmd);
      this.transfers.push(transfer);
    },
    running() {
      return this.isRunning;
    },
    close() {
      this.closed = true;
    },
  };
  return n;
}

function fakeFallback() {
  return {
    handleFrame: vi.fn(),
    handleSelfFrame: vi.fn(),
    stopSelf: vi.fn(),
    setSpeakerVolume: vi.fn(),
    dispose: vi.fn(),
  } satisfies VoicePlaybackLike;
}

const frame = (speaker: number, seq: number, end = false): VoiceFrameHeader => ({ end, target: 0, speaker, seq });
const opus = () => new Uint8Array([0xf0, 1, 2, 3]);
const packets = (n: FakeNode) => n.posted.filter((c): c is Extract<PlayoutWorkletCommand, { t: 'p' }> => c.t === 'p');

let clock = 0;

interface Setup {
  node?: FakeNode | null;
  load?: () => Promise<WebAssembly.Module>;
  create?: () => Promise<PlayoutNode | null>;
  volumeFor?: (s: number) => number;
}

async function make(opts: Setup = {}) {
  const node = opts.node === undefined ? fakeNode() : opts.node;
  const fallback = fakeFallback();
  const createFallback = vi.fn(() => fallback);
  const onSpeaking = vi.fn();
  const p = new VoicePlayout(
    {
      loadModule: opts.load ?? (async () => ({}) as WebAssembly.Module),
      createNode: opts.create ?? (async () => node),
      createFallback,
      now: () => clock,
    },
    { onSpeaking },
    opts.volumeFor ?? (() => 1),
  );
  // loadModule, createNode and the continuation.
  for (let i = 0; i < 5; i++) await Promise.resolve();
  return { p, node: node as FakeNode, fallback, createFallback, onSpeaking };
}

async function ready(opts: Setup = {}) {
  const s = await make(opts);
  s.node.onEvent?.({ t: 'ready' });
  return s;
}

beforeEach(() => {
  clock = 1000;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('VoicePlayout', () => {
  it('plays nothing until the worklet is ready, but already shows who is speaking', async () => {
    const { p, node, onSpeaking } = await make();
    expect(p.path).toBe('starting');
    p.handleFrame(frame(7, 0), opus());
    expect(node.posted).toEqual([]);
    expect(onSpeaking).toHaveBeenLastCalledWith([7]);
    node.onEvent?.({ t: 'ready' });
    expect(p.path).toBe('worklet');
    p.handleFrame(frame(7, 1), opus());
    expect(packets(node).map((c) => c.q)).toEqual([1]);
  });

  it('hands each frame to the worklet as its own copy, transferred, after the speaker\'s volume', async () => {
    const { p, node } = await ready({ volumeFor: (s) => (s === 7 ? 1.5 : 1) });
    const datagram = new Uint8Array([9, 9, 0xf0, 1, 2, 3, 9]);
    p.handleFrame(frame(7, 41, true), datagram.subarray(2, 6));
    expect(node.posted[0]).toEqual({ t: 'vol', k: 7, v: 1.5 });
    const pkt = packets(node)[0];
    expect(pkt).toMatchObject({ k: 7, q: 41, e: true });
    expect(Array.from(pkt.d)).toEqual([0xf0, 1, 2, 3]);
    expect(pkt.d.buffer).not.toBe(datagram.buffer);
    expect(node.transfers[1]).toEqual([pkt.d.buffer]);
    // The volume goes once, with the speaker's first frame.
    p.handleFrame(frame(7, 42), opus());
    expect(node.posted.filter((c) => c.t === 'vol').length).toBe(1);
    expect(p.speakerCount).toBe(1);
  });

  it('passes a bare terminator on for a speaker it has, and makes none for one it has not', async () => {
    const { p, node } = await ready();
    p.handleFrame(frame(7, 0, true), new Uint8Array(0));
    expect(node.posted).toEqual([]);
    p.handleFrame(frame(7, 1), opus());
    p.handleFrame(frame(7, 2, true), new Uint8Array(0));
    expect(packets(node).map((c) => [c.q, c.e, c.d.length])).toEqual([
      [1, false, 4],
      [2, true, 0],
    ]);
  });

  it('is bounded: a speaker past the cap evicts the least recently heard', async () => {
    const { p, node } = await ready();
    for (let s = 1; s <= MAX_VOICE_SPEAKERS; s++) {
      clock += 10;
      p.handleFrame(frame(s, 0), opus());
    }
    clock += 10;
    p.handleFrame(frame(1, 1), opus());
    clock += 10;
    p.handleFrame(frame(99, 0), opus());
    expect(node.posted.filter((c) => c.t === 'drop')).toEqual([{ t: 'drop', k: 2 }]);
    expect(p.speakerCount).toBe(MAX_VOICE_SPEAKERS);
  });

  it('releases a speaker after 10 s of silence', async () => {
    const { p, node } = await ready();
    p.handleFrame(frame(7, 0), opus());
    clock += SPEAKER_IDLE_RELEASE_MS - 1;
    p.sweep();
    expect(p.speakerCount).toBe(1);
    clock += 1;
    p.sweep();
    expect(node.posted.at(-1)).toEqual({ t: 'drop', k: 7 });
    expect(p.speakerCount).toBe(0);
    // Back again: the volume goes with the first frame again.
    p.handleFrame(frame(7, 5), opus());
    expect(node.posted.filter((c) => c.t === 'vol').length).toBe(2);
  });

  it('sets a present speaker\'s volume, clamped to what a person can be boosted to', async () => {
    const { p, node } = await ready();
    p.setSpeakerVolume(7, 0.5);
    expect(node.posted).toEqual([]);
    p.handleFrame(frame(7, 0), opus());
    p.setSpeakerVolume(7, 5);
    p.setSpeakerVolume(7, -1);
    expect(node.posted.filter((c) => c.t === 'vol').map((c) => (c as { v: number }).v)).toEqual([1, 2, 0]);
  });

  it('does not post into a suspended context', async () => {
    const { p, node } = await ready();
    node.isRunning = false;
    p.handleFrame(frame(7, 0), opus());
    expect(packets(node)).toEqual([]);
    node.isRunning = true;
    p.handleFrame(frame(7, 1), opus());
    expect(packets(node).map((c) => c.q)).toEqual([1]);
  });

  it('shows speaking from the first frame, held after the last, cleared at once on the end flag', async () => {
    const { p, onSpeaking } = await ready();
    p.handleFrame(frame(7, 0), opus());
    p.handleFrame(frame(9, 0), opus());
    expect(onSpeaking).toHaveBeenLastCalledWith([7, 9]);
    p.handleFrame(frame(9, 1, true), new Uint8Array(0));
    expect(onSpeaking).toHaveBeenLastCalledWith([7]);
    clock += SPEAKING_HOLD_MS + 1;
    vi.advanceTimersByTime(SPEAKING_HOLD_MS + 1);
    expect(onSpeaking).toHaveBeenLastCalledWith([]);
  });

  it('Hear yourself is a speaker of its own: never in the speaking set or the cap', async () => {
    const { p, node, onSpeaking } = await ready();
    p.handleSelfFrame({ end: true, seq: 0 }, new Uint8Array(0));
    expect(node.posted).toEqual([]);
    p.handleSelfFrame({ end: false, seq: 1 }, opus());
    expect(node.posted[0]).toEqual({ t: 'vol', k: -1, v: 1 });
    expect(packets(node)[0]).toMatchObject({ k: -1, q: 1 });
    expect(onSpeaking).not.toHaveBeenCalled();
    expect(p.speakerCount).toBe(0);
    p.stopSelf();
    expect(node.posted.at(-1)).toEqual({ t: 'drop', k: -1 });
    p.stopSelf();
    expect(node.posted.filter((c) => c.t === 'drop').length).toBe(1);
    // Idle, it is released like anyone.
    p.handleSelfFrame({ end: false, seq: 2 }, opus());
    clock += SPEAKER_IDLE_RELEASE_MS;
    p.sweep();
    expect(node.posted.filter((c) => c.t === 'drop').length).toBe(2);
  });

  it('keeps the worklet\'s last report', async () => {
    const { p, node } = await ready();
    expect(p.stats()).toEqual([]);
    const speakers = [{ key: 7 } as never];
    node.onEvent?.({ t: 'stats', speakers });
    expect(p.stats()).toBe(speakers);
  });

  it('dispose closes the node, and nothing happens after it', async () => {
    const { p, node, onSpeaking } = await ready();
    p.handleFrame(frame(7, 0), opus());
    p.dispose();
    p.dispose();
    expect(node.closed).toBe(true);
    const posted = node.posted.length;
    onSpeaking.mockClear();
    p.handleFrame(frame(7, 1), opus());
    p.handleSelfFrame({ end: false, seq: 0 }, opus());
    node.onEvent?.({ t: 'error', reason: 'late' });
    expect(node.posted.length).toBe(posted);
    expect(onSpeaking).not.toHaveBeenCalled();
  });

  it('a node that arrives after dispose is closed', async () => {
    const node = fakeNode();
    let release!: (n: PlayoutNode) => void;
    const { p, createFallback } = await make({ create: () => new Promise((r) => (release = r)) });
    p.dispose();
    release(node);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(node.closed).toBe(true);
    expect(createFallback).not.toHaveBeenCalled();
  });
});

describe('VoicePlayout falls back to WebCodecs, never fails (D13)', () => {
  const expectFallback = async (s: Awaited<ReturnType<typeof make>>) => {
    expect(s.p.path).toBe('fallback');
    expect(s.createFallback).toHaveBeenCalledTimes(1);
    const payload = opus();
    s.p.handleFrame(frame(7, 0), payload);
    expect(s.fallback.handleFrame).toHaveBeenCalledWith(frame(7, 0), payload);
    s.p.handleSelfFrame({ end: false, seq: 1 }, payload);
    expect(s.fallback.handleSelfFrame).toHaveBeenCalledWith({ end: false, seq: 1 }, payload);
    s.p.setSpeakerVolume(7, 0.3);
    expect(s.fallback.setSpeakerVolume).toHaveBeenCalledWith(7, 0.3);
    s.p.stopSelf();
    expect(s.fallback.stopSelf).toHaveBeenCalled();
    s.p.dispose();
    expect(s.fallback.dispose).toHaveBeenCalled();
  };

  it('when opus.wasm cannot be loaded', async () => {
    await expectFallback(await make({ load: async () => Promise.reject(new Error('the download failed')) }));
  });

  it('when the node cannot be built', async () => {
    await expectFallback(await make({ create: async () => Promise.reject(new Error('addModule failed')) }));
  });

  it('when there is no audio output', async () => {
    await expectFallback(await make({ node: null }));
  });

  it('when the worklet reports an error before it is ready', async () => {
    const s = await make();
    s.node.onEvent?.({ t: 'error', reason: 'instantiate failed' });
    expect(s.node.closed).toBe(true);
    await expectFallback(s);
  });

  it('when the worklet fails mid-session: the speakers it had start over in the fallback', async () => {
    const s = await ready();
    s.p.handleFrame(frame(7, 0), opus());
    s.node.onEvent?.({ t: 'error', reason: 'unreachable' });
    expect(s.p.speakerCount).toBe(0);
    // Nobody stays lit by the tracker that stopped.
    expect(s.onSpeaking).toHaveBeenLastCalledWith([]);
    s.onSpeaking.mockClear();
    // A second error changes nothing.
    s.node.onEvent?.({ t: 'error', reason: 'again' });
    await expectFallback(s);
    // The fallback reports speaking itself: this one's timers are gone.
    vi.advanceTimersByTime(10_000);
    expect(s.onSpeaking).not.toHaveBeenCalled();
  });

  it('when the port throws', async () => {
    const s = await ready();
    s.node.throwOnPost = true;
    s.p.handleFrame(frame(7, 0), opus());
    await expectFallback(s);
  });

  it('stays quiet, without throwing, if the fallback cannot be built either', async () => {
    const node = fakeNode();
    const p = new VoicePlayout(
      {
        loadModule: async () => Promise.reject(new Error('x')),
        createNode: async () => node,
        createFallback: () => {
          throw new Error('no AudioDecoder');
        },
        now: () => clock,
      },
      { onSpeaking: vi.fn() },
      () => 1,
    );
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(p.path).toBe('fallback');
    expect(() => p.handleFrame(frame(7, 0), opus())).not.toThrow();
    p.dispose();
  });
});
