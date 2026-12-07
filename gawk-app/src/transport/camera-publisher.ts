// The camera publisher (R89, docs/93 D5–D7, §5.3): one /publish session for
// one room camera, and the encoder that feeds it.
//
// It is NOT a BroadcastPipeline, on purpose. That class can run twice in a
// tab (all its state is per instance), but everything a camera must not do is
// built into it: it comes back from a dropped session by reclaiming
// `/publish/<id>` on the resume token (a camera never reconnects on its
// resume token, D6), it walks the stream ladder and the probe matrix (D5:
// never the ladder), it carries the audio lane and the Reliable per-GOP
// carrier (§5.3: lowest-latency uplink only), and it owns its capture, where
// a camera swaps tracks inside one session (front/back, another device).
// What a camera does need is the same building blocks, used here directly:
// Encoder and its codec negotiation, FramePreprocessor, the packetizer,
// KeyframeSender (keyframes on reliable streams) and DatagramSender (deltas
// as datagrams, stale ones dropped).
//
// A publisher is single-shot: one ticket, one session, one broadcast ID.
// When the session ends the owner (cameraController.ts) asks the room for a
// new ticket and builds a new publisher; frames keep coming from the same
// capture meanwhile and are dropped here.

import { log } from '../lib/logger';
import { readStreamBytes } from '../lib/bytes';
import { CAMERA_PROFILE, CAMERA_RESOLUTION_RUNG, cameraEncodeConfig, cameraEncodeSize } from '../media/camera';
import { Encoder, type EncodedFrame, type EncoderConfigured } from '../media/encoder';
import { FramePreprocessor } from '../media/preprocess';
import { DEFAULT_CODEC_PREFERENCES } from '../media/types';
import { buildPublishUrl } from './broadcaster';
import { bytesToHex, connectWebTransport, DatagramSender, readDatagrams, type ConnectOptions } from './connection';
import { KeyframeSender } from './keyframe-sender';
import { packetizeDecoderConfig, packetizeFrameWithParity, packetizeStreamKeyframe } from './packetizer';
import { CAP_PARITY_CHUNKS, parseRelayCapabilities } from './parity';
import { CLOCK_MAPPING_INTERVAL_MS, TimeSyncClient } from './time-sync';
import {
  CLOSE_CODE_BROADCAST_ENDED,
  CLOSE_CODE_BROADCASTER_STOPPED,
  CLOSE_CODE_TERMINATED_BY_OPERATOR,
  encodeClockMapping,
  nextFrameId,
  parseBroadcastAnnounce,
  parseResumeToken,
  parseSessionClosing,
  parseTelemetryEndpoint,
  parseTelemetryHello,
  peekType,
  TYPE_BROADCAST_ANNOUNCE,
  TYPE_RELAY_CAPABILITIES,
  TYPE_RESUME_TOKEN,
  TYPE_SESSION_CLOSING,
  TYPE_TELEMETRY_ENDPOINT,
  TYPE_TELEMETRY_HELLO,
  type TelemetryHelloMessage,
} from './wire';

// docs/93 D31: an encoder holding more frames than this is buffering on
// purpose (lookahead), not working through a backlog. 200 ms at 30 fps; a
// realtime encoder holds one or two.
export const CAMERA_HOLD_LIMIT = 6;
// …and one whose median encode latency over the last CAMERA_LATENCY_FRAMES
// frames is above this is too slow for a face, whatever it holds. Chrome's
// software H.264 takes 7–14 ms a frame for the camera (docs/93 §9.2).
export const CAMERA_LATENCY_LIMIT_MS = 150;
export const CAMERA_LATENCY_FRAMES = 10;

// The codec families found holding frames back on this page (e.g. 'avc1'):
// later cameras do not offer them again. Per page, never stored: a browser
// update may fix its encoder.
const heldFamilies = new Set<string>();

const codecFamily = (codec: string) => codec.split('.')[0];

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

// The camera's codec list with the families that held frames left out, but
// never empty: when every family held frames, the last one stays.
function cameraCodecPreferences(all: readonly string[]): string[] {
  const kept = all.filter((c) => !heldFamilies.has(codecFamily(c)));
  if (kept.length > 0) return kept;
  const last = codecFamily(all[all.length - 1]);
  return all.filter((c) => codecFamily(c) === last);
}

// For tests: forget what this page learned.
export function resetHeldCodecs(): void {
  heldFamilies.clear();
}

export interface CameraPublisherOptions {
  serverUrl: string;
  // The room session's own pins (certHashHex / certHashes). Nothing else of
  // ConnectOptions applies: no publish secret, no resume token.
  connectOpts: Pick<ConnectOptions, 'certHashHex' | 'certHashes'>;
  // The publish ticket from CameraTicket, lowercase hex.
  ticketHex: string;
  now?: () => number;
}

// Why a publisher session ended, from its close code (the relay's in-band
// notice where the browser cannot read the code).
// - 'ended' (4000): the relay ended this camera — its owner's control session
//   ended, the room's cameras were turned off, the entry was replaced, the
//   publisher grace ran out, the room got a new home (docs/93 §5.2 steps 7
//   and 8). Not a drop: the close itself asks for no new ticket.
// - 'moderated' (4006): an operator ended it, and the owner must not start
//   another by itself (step 7).
// - 'dropped': everything else — no code at all, a drain, a lost path. The
//   relay never closes a publisher with 4014; that code is ours (close(true)).
export type CameraCloseCause = 'dropped' | 'ended' | 'moderated';

export function cameraCloseCause(closeCode: number | null): CameraCloseCause {
  if (closeCode === CLOSE_CODE_BROADCAST_ENDED) return 'ended';
  if (closeCode === CLOSE_CODE_TERMINATED_BY_OPERATOR) return 'moderated';
  return 'dropped';
}

// How a publisher stopped working, when the owner did not close it.
// - 'closed': the session ended; `cause` says how.
// - 'encoder': no codec could be negotiated for the camera's frames, or the
//   encoder failed. The session has been closed (4014).
export type CameraPublisherGone =
  | { kind: 'closed'; closeCode: number | null; cause: CameraCloseCause; reason: string }
  | { kind: 'encoder'; message: string };

// What the camera reports to telemetry once a second (R93, docs/97 D6,
// §5.4): what the D31 rule measures, plus counters.
export interface CameraStats {
  // The codec the running encoder negotiated; absent between encoders.
  codec?: string;
  // Median encode latency over the last CAMERA_LATENCY_FRAMES frames (the
  // D31 window); absent before the encoder's first frame.
  encodeLatencyMs?: number;
  // Frames inside the encoder now (Encoder.held).
  held: number;
  // Frames encoded, and frames handed to the session, per second.
  encodedFps: number;
  sentFps: number;
  // The encoder's size; 0 between encoders.
  width: number;
  height: number;
  // Keyframes and codec swaps since the session started.
  keyframes: number;
  swaps: number;
}

export interface CameraPublisherCallbacks {
  // The relay minted the broadcast: both the ID and its resume token are in.
  // Fired once; the owner answers with CameraAttach.
  onMinted: (broadcastId: string, resumeTokenHex: string) => void;
  // Fired at most once, and never after close().
  onGone: (gone: CameraPublisherGone) => void;
  onEncoderConfigured?: (info: EncoderConfigured) => void;
  // R93 (docs/97 D6): this session's telemetry identity and the fleet's
  // advertised ingest URL, as the relay sends every publisher. The token is
  // a bearer credential: it goes to a collector, never to a store or a log.
  onTelemetryHello?: (hello: TelemetryHelloMessage) => void;
  onTelemetryEndpoint?: (url: string) => void;
  // Once a second while the session is up.
  onStats?: (stats: CameraStats) => void;
  // A codec family that held frames back was replaced (D31), by families,
  // e.g. ('avc1', 'vp09'). Fired when the new encoder is configured.
  onCodecSwap?: (from: string, to: string) => void;
}

// start() failed: the relay refused the ticket, or could not be reached. The
// browser cannot tell which (the status of a refused CONNECT is hidden).
export class CameraPublishError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'CameraPublishError';
    this.cause = cause;
  }
}

// What cameraController.ts drives; faked in its tests.
export interface CameraPublisherLike {
  // Dials. Rejects with CameraPublishError; resolves quietly after close().
  start(): Promise<void>;
  // Takes ownership of the frame: it is encoded or dropped, and closed.
  pushFrame(frame: VideoFrame): void;
  // The frames that follow come from another track (front ⇄ back, another
  // device): the encoder is rebuilt from the first of them, in this session.
  trackChanged(): void;
  // Releases the session and the encoder. `end` closes with 4014, so the
  // relay ends the camera now (docs/93 D6); otherwise a plain close.
  close(end: boolean): void;
}

export class CameraPublisher implements CameraPublisherLike {
  private readonly opts: CameraPublisherOptions;
  private readonly cb: CameraPublisherCallbacks;
  private readonly now: () => number;

  private wt: WebTransport | null = null;
  private sender: DatagramSender | null = null;
  private readonly keyframes: KeyframeSender;
  private timeSync: TimeSyncClient | null = null;
  private clockMappingTimer: ReturnType<typeof setInterval> | null = null;
  private lastMappingSentAt: number | null = null;
  private dialAbort: AbortController | null = null;

  private preprocessor = CameraPublisher.newPreprocessor();
  private encoder: Encoder | null = null;
  private encoderIniting = false;
  // Bumped by trackChanged(): an encoder whose configure() resumes under
  // another value was negotiated for the old track and is discarded.
  private trackEpoch = 0;
  private encoderDims: { width: number; height: number } | null = null;
  // The codec the running encoder negotiated, and its last frames' encode
  // latencies (ms), newest last.
  private encoderCodec: string | null = null;
  private latencies: number[] = [];
  // The family dropIfHolding() gave up on, until the next encoder names its
  // replacement (onCodecSwap).
  private swapFrom: string | null = null;

  // Telemetry counters (CameraStats): since the session started, and at the
  // last stats report.
  private encodedFrames = 0;
  private sentFrames = 0;
  private keyframeCount = 0;
  private swapCount = 0;
  private statsAt: number | null = null;
  private statsEncoded = 0;
  private statsSent = 0;

  private closed = false;
  // close(true) was asked for: every close from then on, including a dial
  // that raced it, carries 4014.
  private endOnClose = false;
  private goneReported = false;
  private closingNotice: number | null = null;

  private broadcastId: string | null = null;
  private resumeTokenHex: string | null = null;
  private minted = false;

  private frameId = 0;
  private gop = 0;
  private parityLevel = 0;
  private configDatagram: Uint8Array<ArrayBuffer> | null = null;

  constructor(opts: CameraPublisherOptions, cb: CameraPublisherCallbacks) {
    this.opts = opts;
    this.cb = cb;
    this.now = opts.now ?? (() => performance.now());
    this.keyframes = new KeyframeSender({ now: () => this.now(), gopMs: CAMERA_PROFILE.keyframeIntervalMs });
  }

  // Caps a camera that delivers more than the profile, and gates its rate.
  private static newPreprocessor(): FramePreprocessor {
    const pre = new FramePreprocessor();
    pre.setTarget(CAMERA_RESOLUTION_RUNG, CAMERA_PROFILE.framerate);
    return pre;
  }

  async start(): Promise<void> {
    if (this.closed) return;
    const dialAbort = new AbortController();
    this.dialAbort = dialAbort;
    let wt: WebTransport;
    try {
      wt = await connectWebTransport(
        buildPublishUrl(this.opts.serverUrl, { cameraTicket: this.opts.ticketHex }),
        this.opts.connectOpts,
        dialAbort.signal,
        // The ticket's nonce is good for one CONNECT (docs/93 D7): a redial
        // with it is a certain 403. A dial that goes unanswered fails back to
        // the controller, which asks for a new ticket.
        { retry: false },
      );
    } catch (e) {
      // close() aborted the dial: not a failure, and nothing was opened.
      if (this.closed) return;
      throw new CameraPublishError(e);
    } finally {
      this.dialAbort = null;
    }
    if (this.closed) {
      // close() raced a dial that still completed: an abandoned session would
      // be a camera nobody owns, held until the ticket's expiry.
      this.closeSession(wt);
      return;
    }
    this.wt = wt;
    try {
      this.sender = new DatagramSender(wt, {
        now: () => this.now(),
        maxAgeMs: CAMERA_PROFILE.keyframeIntervalMs,
        gopBlocked: (gop) => this.keyframes.deltasBlocked(gop),
      });
    } catch (e) {
      // The relay already minted a broadcast for this session: end it.
      this.closed = true;
      this.endOnClose = true;
      this.closeSession(wt);
      this.wt = null;
      throw new CameraPublishError(e);
    }
    this.keyframes.attach(() => wt.createUnidirectionalStream());

    // wt.closed is the one signal that carries the close code; the datagram
    // loop and failed sends defer to it.
    void wt.closed
      .then((info) => this.handleSessionGone((info as { closeCode?: number } | undefined)?.closeCode ?? null, 'session closed by the relay'))
      .catch((e: unknown) => {
        const err = e as { closeCode?: number; message?: string } | null;
        this.handleSessionGone(err?.closeCode ?? null, err?.message ?? 'session lost');
      });
    void this.readServerMessages(wt);

    // The broadcaster's clock mapping, as a stream publishes it: what lets a
    // viewer state a face's capture-to-render latency (docs/93 D10 is
    // measured from it).
    const sender = this.sender;
    this.timeSync = new TimeSyncClient((d) => void sender.send([d], { kind: 'control' }).catch(() => {}));
    this.timeSync.start();
    void readDatagrams(wt, (dgram) => {
      this.timeSync?.handleDatagram(dgram);
    }).catch(() => {});
    this.statsAt = this.now();
    this.clockMappingTimer = setInterval(() => {
      this.maybeSendClockMapping();
      this.reportStats();
    }, 1000);
  }

  private async readServerMessages(wt: WebTransport): Promise<void> {
    try {
      const reader = wt.incomingUnidirectionalStreams.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          if (value) void this.readServerMessage(value);
        }
      } finally {
        reader.releaseLock();
      }
    } catch (e) {
      if (!this.closed) log.info('Camera publisher: server message stream ended:', e);
    }
  }

  private async readServerMessage(stream: ReadableStream<Uint8Array>): Promise<void> {
    try {
      const data = await readStreamBytes(stream);
      if (this.closed) return;
      switch (peekType(data).msgType) {
        case TYPE_BROADCAST_ANNOUNCE:
          this.broadcastId = parseBroadcastAnnounce(data);
          this.maybeMinted();
          break;
        case TYPE_RESUME_TOKEN:
          this.resumeTokenHex = bytesToHex(parseResumeToken(data));
          this.maybeMinted();
          break;
        case TYPE_RELAY_CAPABILITIES: {
          const caps = parseRelayCapabilities(data);
          this.parityLevel = caps.flags & CAP_PARITY_CHUNKS ? caps.parityLevel : 0;
          break;
        }
        // The relay is about to close this session with this code. Chrome
        // never reads the close code itself (docs/gotchas.md), so this is how
        // an operator's kill (4006) and a camera the relay ended (4000) are
        // told from a drop.
        case TYPE_SESSION_CLOSING:
          this.closingNotice = parseSessionClosing(data);
          break;
        // R93 (docs/97 D6): the camera reports as a broadcaster; its owner
        // decides whether a collector begins.
        case TYPE_TELEMETRY_HELLO:
          this.cb.onTelemetryHello?.(parseTelemetryHello(data));
          break;
        case TYPE_TELEMETRY_ENDPOINT:
          this.cb.onTelemetryEndpoint?.(parseTelemetryEndpoint(data));
          break;
        default:
          // Relay identity, PoP offers: not a camera's business.
          break;
      }
    } catch (e) {
      if (!this.closed) log.info('Camera publisher: server message unreadable:', e);
    }
  }

  private maybeMinted(): void {
    if (this.minted || this.closed || this.broadcastId === null || this.resumeTokenHex === null) return;
    this.minted = true;
    this.cb.onMinted(this.broadcastId, this.resumeTokenHex);
  }

  // ---- Frames --------------------------------------------------------------

  pushFrame(frame: VideoFrame): void {
    if (this.closed || !this.sender) {
      frame.close();
      return;
    }
    const processed = this.preprocessor.process(frame);
    if (!processed) return;

    // The frames stopped matching the encoder: another camera, the other
    // facing, a rotated phone. Negotiate again from this frame, exactly like
    // the first one — same session, same broadcast ID (docs/93 CM6).
    if (this.encoder && this.dimsChanged(processed)) {
      log.info('Camera encoder reset: the frame size changed.');
      this.encoder.dispose();
      this.encoder = null;
      this.encoderDims = null;
    }
    if (!this.encoder) {
      if (this.encoderIniting) {
        processed.close();
        return;
      }
      this.initEncoder(processed);
      return;
    }
    this.encoder.encode(processed);
    processed.close();
    this.dropIfHolding();
  }

  // An encoder that holds frames back adds their age to every face (D31):
  // the next frame starts a new one without its codec family, in the same
  // session, as a size change does. The last family is kept whatever it does.
  private dropIfHolding(): void {
    const enc = this.encoder;
    if (!enc || this.encoderCodec === null) return;
    const held = enc.held;
    const slow = this.latencies.length >= CAMERA_LATENCY_FRAMES ? median(this.latencies) : 0;
    if (held <= CAMERA_HOLD_LIMIT && slow <= CAMERA_LATENCY_LIMIT_MS) return;
    const family = codecFamily(this.encoderCodec);
    const offered = cameraCodecPreferences(DEFAULT_CODEC_PREFERENCES);
    if (offered.every((c) => codecFamily(c) === family)) return;
    heldFamilies.add(family);
    this.swapFrom = family;
    log.info(
      `Camera encoder reset: ${this.encoderCodec} held ${held} frames back, median encode ${Math.round(slow)} ms; trying without ${family}.`,
    );
    enc.dispose();
    this.encoder = null;
    this.encoderDims = null;
    this.encoderCodec = null;
    this.latencies = [];
  }

  trackChanged(): void {
    if (this.closed) return;
    this.trackEpoch++;
    // A new track's timestamps need not continue the old one's: a rate gate
    // anchored on the old schedule could hold every new frame back.
    this.preprocessor = CameraPublisher.newPreprocessor();
    // Same session, same broadcast ID (docs/93 CM6). The size cannot be what
    // decides: both cameras of a phone can deliver the same one. The next
    // frame configures a new encoder and is its first input, a keyframe.
    if (this.encoder) {
      log.info('Camera encoder reset: a new track.');
      this.encoder.dispose();
      this.encoder = null;
      this.encoderDims = null;
    }
  }

  private dimsChanged(frame: VideoFrame): boolean {
    const size = cameraEncodeSize(frame.displayWidth, frame.displayHeight);
    return this.encoderDims !== null && (this.encoderDims.width !== size.width || this.encoderDims.height !== size.height);
  }

  // Configures the encoder from an actual frame — never getSettings(). The
  // frame becomes its first input, a keyframe.
  private initEncoder(firstFrame: VideoFrame): void {
    this.encoderIniting = true;
    const epoch = this.trackEpoch;
    const profile = cameraEncodeConfig(firstFrame.displayWidth, firstFrame.displayHeight);
    const config = { ...profile, codecPreferences: cameraCodecPreferences(profile.codecPreferences) };
    const enc = new Encoder(config, {
      onEncoded: (encoded) => this.handleEncoded(encoded),
      onError: (e) => this.failEncoder(e),
    });
    void (async () => {
      try {
        const chosen = await enc.configure();
        if (this.closed) {
          firstFrame.close();
          enc.dispose();
          return;
        }
        if (epoch !== this.trackEpoch) {
          // Negotiated for a track that was swapped out meanwhile: the next
          // frame, of the new track, starts over.
          firstFrame.close();
          enc.dispose();
          this.encoderIniting = false;
          return;
        }
        this.encoder = enc;
        this.encoderCodec = chosen.codec;
        this.latencies = [];
        this.encoderDims = { width: config.width, height: config.height };
        this.encoderIniting = false;
        if (this.swapFrom !== null) {
          const from = this.swapFrom;
          this.swapFrom = null;
          this.swapCount++;
          this.cb.onCodecSwap?.(from, codecFamily(chosen.codec));
        }
        this.cb.onEncoderConfigured?.(chosen);
        enc.encode(firstFrame);
        firstFrame.close();
      } catch (e) {
        firstFrame.close();
        enc.dispose();
        this.encoderIniting = false;
        this.failEncoder(e instanceof Error ? e : new Error(String(e)));
      }
    })();
  }

  private failEncoder(err: Error): void {
    if (this.closed) return;
    log.error('Camera encoder failed:', err);
    this.goneReported = true;
    this.close(true);
    this.cb.onGone({ kind: 'encoder', message: err.message });
  }

  private handleEncoded(encoded: EncodedFrame): void {
    if (this.closed || !this.sender) return;
    this.latencies.push(encoded.encodeEndMs - encoded.encodeStartMs);
    if (this.latencies.length > CAMERA_LATENCY_FRAMES) this.latencies.shift();
    this.encodedFrames++;
    const chunk = encoded.chunk;
    if (chunk.type === 'key') {
      this.gop++;
      this.keyframeCount++;
    }

    const decoderConfig = encoded.meta?.decoderConfig;
    try {
      if (decoderConfig?.codec) {
        this.configDatagram = packetizeDecoderConfig(decoderConfig.codec, decoderConfig.description);
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const frameId = this.frameId;
      this.frameId = nextFrameId(frameId);
      const timestampUs = BigInt(Math.round(chunk.timestamp));

      if (chunk.type === 'key') {
        // Keyframe → one reliable uni stream with the config embedded, so a
        // lost datagram cannot strand a GOP. Never a GOP carrier (§5.3).
        const msg = packetizeStreamKeyframe({ frameId, timestampUs }, this.configDatagram ?? new Uint8Array(0), data);
        this.keyframes.produce(this.gop, msg);
        this.sentFrames++;
        return;
      }
      const { datagrams, parity } = packetizeFrameWithParity(
        { frameId, keyframe: false, timestampUs },
        data,
        this.parityLevel,
        this.wt?.datagrams.maxDatagramSize,
      );
      const all = parity.length > 0 ? [...datagrams, ...parity] : datagrams;
      // A failed send means the session is dying: wt.closed reports it.
      this.sender.send(all, { kind: 'delta', gop: this.gop }).catch(() => {});
      this.sentFrames++;
    } catch (e) {
      this.failEncoder(e instanceof Error ? e : new Error(String(e)));
    }
  }

  private maybeSendClockMapping(): void {
    if (this.closed || !this.sender) return;
    const sync = this.timeSync?.sample();
    if (!sync) return;
    const now = this.now();
    if (this.lastMappingSentAt !== null && now - this.lastMappingSentAt < CLOCK_MAPPING_INTERVAL_MS) return;
    this.lastMappingSentAt = now;
    this.sender.send([encodeClockMapping(sync.offsetUs)], { kind: 'control' }).catch(() => {});
  }

  // The once-a-second CameraStats (docs/97 §5.4). Rates are over the time
  // since the last report, by the publisher's own clock.
  private reportStats(): void {
    if (this.closed || !this.cb.onStats) return;
    const now = this.now();
    const elapsed = this.statsAt === null ? 0 : (now - this.statsAt) / 1000;
    const rate = (n: number) => (elapsed > 0 ? Math.round((n / elapsed) * 10) / 10 : 0);
    const stats: CameraStats = {
      ...(this.encoderCodec === null ? {} : { codec: this.encoderCodec }),
      ...(this.latencies.length > 0 ? { encodeLatencyMs: Math.round(median(this.latencies)) } : {}),
      held: this.encoder?.held ?? 0,
      encodedFps: rate(this.encodedFrames - this.statsEncoded),
      sentFps: rate(this.sentFrames - this.statsSent),
      width: this.encoderDims?.width ?? 0,
      height: this.encoderDims?.height ?? 0,
      keyframes: this.keyframeCount,
      swaps: this.swapCount,
    };
    this.statsAt = now;
    this.statsEncoded = this.encodedFrames;
    this.statsSent = this.sentFrames;
    this.cb.onStats(stats);
  }

  // ---- Endings -------------------------------------------------------------

  private handleSessionGone(closeCode: number | null, reason: string): void {
    if (this.closed || this.goneReported) return;
    this.goneReported = true;
    const code = closeCode ?? this.closingNotice;
    this.close(false);
    this.cb.onGone({
      kind: 'closed',
      closeCode: code,
      cause: cameraCloseCause(code),
      reason,
    });
  }

  close(end: boolean): void {
    if (this.closed) return;
    this.closed = true;
    this.endOnClose = end;
    // Never after close(): the owner already knows.
    this.goneReported = true;
    this.dialAbort?.abort();
    if (this.clockMappingTimer !== null) {
      clearInterval(this.clockMappingTimer);
      this.clockMappingTimer = null;
    }
    this.timeSync?.stop();
    this.timeSync = null;
    this.keyframes.detach(false);
    // Dispose, not a flushing close: a wedged hardware encoder's flush would
    // hold the session open.
    this.encoder?.dispose();
    this.encoder = null;
    this.sender?.close();
    this.sender = null;
    if (this.wt) this.closeSession(this.wt);
    this.wt = null;
  }

  private closeSession(wt: WebTransport): void {
    try {
      if (this.endOnClose) wt.close({ closeCode: CLOSE_CODE_BROADCASTER_STOPPED, reason: 'camera off' });
      else wt.close();
    } catch {
      // already closed by the relay
    }
  }
}
