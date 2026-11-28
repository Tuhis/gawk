// Room voice playback through the playout worklet (R90, docs/94 D1, D11,
// D13): the main thread's half. It hands every VoiceFrame to the one
// gawk-voice-playout node on the room's voice bus as it arrives, and keeps
// what the worklet cannot see: who is speaking (speaking.ts), which
// speakers exist (bounded, released when idle) and each one's volume.
//
// Fallbacks, never a failure (D13): while opus.wasm and the node are on
// their way frames are not played; if either cannot start, or the worklet
// reports an error later, the WebCodecs path (voicePlayback.ts) takes over
// for the rest of the voice session.

import { log } from '../../../lib/logger';
import type { VoiceFrameHeader } from '../../../transport/wire';
import type { AudioOutput } from '../../viewer/audioSink';
import { loadOpus } from './opusDecoder';
import { SpeakingTracker } from './speaking';
import { MAX_SPEAKER_VOLUME } from './voicePrefs';
import {
  MAX_VOICE_SPEAKERS,
  SPEAKER_IDLE_RELEASE_MS,
  type VoicePlaybackCallbacks,
  type VoicePlaybackLike,
} from './voicePlayback';
import {
  PLAYOUT_PROCESSOR_NAME,
  PLAYOUT_PROCESSOR_SOURCE,
  type PlayoutProcessorOptions,
  type PlayoutSpeakerStats,
  type PlayoutWorkletCommand,
  type PlayoutWorkletEvent,
} from './voicePlayout';

const SWEEP_INTERVAL_MS = 1000;
// The self speaker's key (Hear yourself); Mumble sessions are unsigned.
const SELF = -1;

// The node, as much of it as this needs.
export interface PlayoutNode {
  post(cmd: PlayoutWorkletCommand, transfer?: Transferable[]): void;
  onEvent: ((e: PlayoutWorkletEvent) => void) | null;
  // Whether audio is being rendered: packets posted to a suspended context
  // would all seem to arrive at once when it resumes.
  running(): boolean;
  close(): void;
}

export interface VoicePlayoutDeps {
  // Compiles opus.wasm; rejects with a reason.
  loadModule: () => Promise<WebAssembly.Module>;
  // Builds the node on the voice bus; null where there is no audio output.
  createNode: (module: WebAssembly.Module) => Promise<PlayoutNode | null>;
  // The WebCodecs path, built only if this one cannot run.
  createFallback: (cb: VoicePlaybackCallbacks) => VoicePlaybackLike;
  now: () => number;
}

const registered = new WeakMap<BaseAudioContext, Promise<void>>();

// Registers the playout processor on a context, once.
function addPlayoutModule(ctx: AudioContext): Promise<void> {
  let p = registered.get(ctx);
  if (!p) {
    const url = URL.createObjectURL(new Blob([PLAYOUT_PROCESSOR_SOURCE], { type: 'application/javascript' }));
    p = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    registered.set(ctx, p);
    // A failed registration is retried by the next voice session.
    p.catch(() => registered.delete(ctx));
  }
  return p;
}

export function realPlayoutDeps(
  output: () => AudioOutput | null,
  createFallback: (cb: VoicePlaybackCallbacks) => VoicePlaybackLike,
): VoicePlayoutDeps {
  return {
    loadModule: () => loadOpus(),
    createNode: async (module) => {
      const out = output();
      if (!out) return null;
      const ctx = out.context;
      await addPlayoutModule(ctx);
      const options: PlayoutProcessorOptions = { module };
      const node = new AudioWorkletNode(ctx, PLAYOUT_PROCESSOR_NAME, {
        numberOfInputs: 0,
        outputChannelCount: [2],
        processorOptions: options,
      });
      node.connect(out.destination);
      const wrapped: PlayoutNode = {
        post: (cmd, transfer) => node.port.postMessage(cmd, transfer ?? []),
        onEvent: null,
        running: () => ctx.state === 'running',
        close: () => {
          try {
            node.port.postMessage({ t: 'close' } satisfies PlayoutWorkletCommand);
            node.disconnect();
          } catch {
            // already gone
          }
        },
      };
      node.port.onmessage = (e: MessageEvent<PlayoutWorkletEvent>) => wrapped.onEvent?.(e.data);
      node.onprocessorerror = () => wrapped.onEvent?.({ t: 'error', reason: 'the audio worklet stopped' });
      return wrapped;
    },
    createFallback,
    now: () => performance.now(),
  };
}

export class VoicePlayout implements VoicePlaybackLike {
  private readonly deps: VoicePlayoutDeps;
  private readonly cb: VoicePlaybackCallbacks;
  private readonly volumeFor: (session: number) => number;
  // 'starting' until the node says ready; then the worklet plays, or the
  // fallback does.
  private mode: 'starting' | 'worklet' | 'fallback' = 'starting';
  private node: PlayoutNode | null = null;
  private fallback: VoicePlaybackLike | null = null;
  // Each speaker in the worklet, and when they were last heard.
  private readonly speakers = new Map<number, number>();
  private selfAtMs: number | null = null;
  private readonly speaking = new SpeakingTracker();
  private speakingTimer: ReturnType<typeof setTimeout> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private lastStats: PlayoutSpeakerStats[] = [];
  private disposed = false;

  constructor(deps: VoicePlayoutDeps, cb: VoicePlaybackCallbacks, volumeFor: (session: number) => number) {
    this.deps = deps;
    this.cb = cb;
    this.volumeFor = volumeFor;
    this.sweepTimer = setInterval(() => this.sweep(), SWEEP_INTERVAL_MS);
    void this.start();
  }

  private async start(): Promise<void> {
    let node: PlayoutNode | null = null;
    try {
      const module = await this.deps.loadModule();
      if (this.disposed) return;
      node = await this.deps.createNode(module);
    } catch (e) {
      this.fallBack(e instanceof Error ? e.message : String(e));
      return;
    }
    if (this.disposed) {
      node?.close();
      return;
    }
    if (!node) {
      // No audio output: the fallback is silent there too, and says so.
      this.fallBack('there is no audio output');
      return;
    }
    this.node = node;
    node.onEvent = (e) => this.onEvent(e);
  }

  private onEvent(e: PlayoutWorkletEvent): void {
    if (this.disposed) return;
    if (e.t === 'ready') {
      if (this.mode === 'starting') this.mode = 'worklet';
    } else if (e.t === 'error') {
      this.fallBack(e.reason);
    } else if (e.t === 'stats') {
      this.lastStats = e.speakers;
    }
  }

  // The WebCodecs path takes over, for good. It tracks speaking itself.
  private fallBack(reason: string): void {
    if (this.disposed || this.mode === 'fallback') return;
    log.warn(`voice playout worklet unavailable (${reason}); playing through WebCodecs`);
    this.mode = 'fallback';
    this.node?.close();
    this.node = null;
    this.speakers.clear();
    this.selfAtMs = null;
    if (this.speakingTimer !== null) clearTimeout(this.speakingTimer);
    this.speakingTimer = null;
    // The fallback reports speaking from here on; nobody is left lit by a
    // tracker that has stopped.
    const lit = this.speaking.speaking().length > 0;
    this.speaking.clear();
    if (lit) this.emitSpeaking();
    try {
      this.fallback = this.deps.createFallback(this.cb);
    } catch (e) {
      log.warn('voice playback could not start:', e);
    }
  }

  // Which path is playing; for the tests and diagnostics.
  get path(): 'starting' | 'worklet' | 'fallback' {
    return this.mode;
  }

  get speakerCount(): number {
    return this.speakers.size;
  }

  // The worklet's last report (docs/94 D12): every speaker's counters.
  stats(): PlayoutSpeakerStats[] {
    return this.lastStats;
  }

  handleFrame(header: VoiceFrameHeader, payload: Uint8Array): void {
    if (this.disposed) return;
    if (this.fallback) {
      this.fallback.handleFrame(header, payload);
      return;
    }
    if (this.mode === 'fallback') return;
    const now = this.deps.now();
    const session = header.speaker;
    if (this.speaking.frame(session, header.end, now)) this.emitSpeaking();
    this.armSpeakingTimer();
    if (this.mode !== 'worklet') return;
    const bare = header.end && payload.length === 0;
    if (!this.speakers.has(session)) {
      if (bare) return;
      if (this.speakers.size >= MAX_VOICE_SPEAKERS) {
        let oldest: number | null = null;
        for (const [s, at] of this.speakers) if (oldest === null || at < this.speakers.get(oldest)!) oldest = s;
        if (oldest !== null) this.release(oldest);
      }
      this.postVolume(session, this.volumeFor(session));
    }
    this.speakers.set(session, now);
    this.send(session, header, payload);
  }

  handleSelfFrame(header: Pick<VoiceFrameHeader, 'end' | 'seq'>, payload: Uint8Array): void {
    if (this.disposed) return;
    if (this.fallback) {
      this.fallback.handleSelfFrame(header, payload);
      return;
    }
    if (this.mode !== 'worklet') return;
    if (this.selfAtMs === null) {
      if (header.end && payload.length === 0) return;
      this.post({ t: 'vol', k: SELF, v: 1 });
    }
    this.selfAtMs = this.deps.now();
    this.send(SELF, header, payload);
  }

  stopSelf(): void {
    if (this.fallback) {
      this.fallback.stopSelf();
      return;
    }
    if (this.selfAtMs === null) return;
    this.selfAtMs = null;
    this.post({ t: 'drop', k: SELF });
  }

  setSpeakerVolume(session: number, volume: number): void {
    if (this.fallback) {
      this.fallback.setSpeakerVolume(session, volume);
      return;
    }
    if (this.speakers.has(session)) this.postVolume(session, volume);
  }

  // Releases every speaker idle past SPEAKER_IDLE_RELEASE_MS. Run on an
  // interval; exposed for the tests.
  sweep(): void {
    if (this.mode !== 'worklet') return;
    const now = this.deps.now();
    for (const [session, at] of [...this.speakers]) {
      if (now - at >= SPEAKER_IDLE_RELEASE_MS) this.release(session);
    }
    if (this.selfAtMs !== null && now - this.selfAtMs >= SPEAKER_IDLE_RELEASE_MS) this.stopSelf();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.sweepTimer !== null) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    if (this.speakingTimer !== null) clearTimeout(this.speakingTimer);
    this.speakingTimer = null;
    this.speaking.clear();
    this.speakers.clear();
    this.selfAtMs = null;
    this.node?.close();
    this.node = null;
    this.fallback?.dispose();
    this.fallback = null;
  }

  private release(session: number): void {
    this.speakers.delete(session);
    this.post({ t: 'drop', k: session });
  }

  private send(key: number, header: Pick<VoiceFrameHeader, 'end' | 'seq'>, payload: Uint8Array): void {
    // A suspended context renders nothing and its clock stands still: every
    // packet would seem to arrive at the moment it resumes.
    if (!this.node?.running()) return;
    // The payload is a view of the datagram; the worklet gets its own copy.
    const d = payload.slice();
    this.post({ t: 'p', k: key, q: header.seq, e: header.end, d }, [d.buffer]);
  }

  private postVolume(key: number, volume: number): void {
    this.post({ t: 'vol', k: key, v: Math.max(0, Math.min(MAX_SPEAKER_VOLUME, volume)) });
  }

  private post(cmd: PlayoutWorkletCommand, transfer?: Transferable[]): void {
    try {
      this.node?.post(cmd, transfer);
    } catch (e) {
      this.fallBack(e instanceof Error ? e.message : String(e));
    }
  }

  private armSpeakingTimer(): void {
    if (this.speakingTimer !== null) clearTimeout(this.speakingTimer);
    this.speakingTimer = null;
    const due = this.speaking.nextExpiryMs();
    if (due === null || this.disposed) return;
    this.speakingTimer = setTimeout(
      () => {
        this.speakingTimer = null;
        if (this.speaking.expire(this.deps.now())) this.emitSpeaking();
        this.armSpeakingTimer();
      },
      Math.max(0, due - this.deps.now()),
    );
  }

  private emitSpeaking(): void {
    this.cb.onSpeaking(this.speaking.speaking());
  }
}
