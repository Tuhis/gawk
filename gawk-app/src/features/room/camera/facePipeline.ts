// One subscribe session of a face (R89, docs/93 D11, §5.4): /subscribe with
// the room's view ticket → reassemble → reorder → one VideoDecoder → frames.
//
// It is NOT a ViewerPipeline, on purpose. That class reads and writes the
// page's playback state — the playout mode and its offset controller, the
// A/V sync anchor, the Resilient bounds, the stripe mode — which is one set
// of module values per thread, shared by every pipeline on it and set from
// the room's playback preset. A face must play at the live edge whatever the
// preset is, and eight faces must not feed a stream's playout controller. So
// this builds the same stages from the same parts, pinned to the live edge:
// the reorder buffer with a zero playout offset and no Resilient bounds, no
// audio lane (audio datagrams are not even demuxed), no deep buffer or
// `delivery=reliable` (so the relay keeps no ring for it), and no striping
// (setStripe is never called).
//
// Single-shot, like ViewerPipeline: facePlayer.ts builds a new one per dial.
//
// R93 (docs/97 D7, §5.4): each attempt is one telemetry session, as the relay
// sees it: a viewer with `media: "camera"`, begun on the session's hello
// behind the room view's gate, sampled once a second (FaceStats) and ended
// with the pipeline.

import { log } from '../../../lib/logger';
import { getMaxDecoderQueueSize } from '../../../config';
import { Decoder } from '../../../media/decoder';
import { normalizeAvccExtradata } from '../../../transport/avcc';
import { appendClientIdentity } from '../../../transport/client-identity';
import type { ConnectOptions } from '../../../transport/connection';
import { Reassembler } from '../../../transport/reassembler';
import { ReorderBuffer, type ReleasedFrame } from '../../../transport/reorder-buffer';
import {
  LocalViewerTransport,
  type TransportClosedInfo,
  type ViewerTransport,
  type ViewerTransportFactory,
} from '../../../transport/viewer-transport';
import type { DecoderConfigMessage } from '../../../transport/wire';
import { CallReporter, type CallReporterDeps } from '../callReporter';
import type { FacePipelineCallbacks, FacePipelineFactory, FacePipelineHandle } from './facePlayer';

// How often the reorder buffer's time-bounded waits are re-evaluated.
const REORDER_TICK_MS = 16;
// How often a reporting face samples its FaceStats.
export const FACE_STATS_MS = 1000;

// What a face reports once a second (docs/97 §5.4).
export interface FaceStats {
  // Frames received (whole, into the reorder buffer) and decoded, per second.
  receivedFps: number;
  decodedFps: number;
  // Since the session started.
  framesDecoded: number;
  // Frames the reorder buffer dropped: stale or evicted deltas, frames that
  // waited for a keyframe in vain, a GOP that came after its deadline.
  droppedFrames: number;
  // From the dial to the first picture; absent until there is one.
  firstFrameMs?: number;
}

// `/subscribe/<id>?camera=<ticket>`: the view ticket is the camera's gate
// (docs/93 D22). Nothing else of a stream's subscribe applies.
export function faceSubscribeUrl(serverUrl: string, broadcastId: string, ticketHex: string): string {
  const url = new URL(`/subscribe/${broadcastId}`, serverUrl);
  url.searchParams.set('camera', ticketHex);
  appendClientIdentity(url);
  return url.toString();
}

export class FacePipeline implements FacePipelineHandle {
  private readonly url: string;
  private readonly connectOpts: ConnectOptions;
  private readonly cb: FacePipelineCallbacks;
  private readonly transportFactory: ViewerTransportFactory;

  private transport: ViewerTransport | null = null;
  private decoder: Decoder | null = null;
  private reassembler: Reassembler | null = null;
  private reorder: ReorderBuffer | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private ended = false;

  // Decoder ops are chained so configure completes before any decode and
  // decodes stay in order (ViewerPipeline's discipline).
  private decoderChain: Promise<void> = Promise.resolve();
  // Bumped when the decoder is replaced, so the old one's failures are ignored.
  private decoderGeneration = 0;
  private pendingDecodes = 0;
  private waitingForKeyframe = true;
  private lastConfigKey: string | null = null;
  private lastConfig: DecoderConfigMessage | null = null;
  private pendingConfig: DecoderConfigMessage | null = null;
  // One software retry after a decode error: several faces can exhaust a
  // GPU's hardware decoder sessions.
  private preferSoftware = false;

  // Telemetry (FaceStats): null when this face does not report at all.
  private readonly reporter: CallReporter<FaceStats> | null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private dialAt = 0;
  private firstFrameMs: number | null = null;
  private framesReceived = 0;
  private framesDecoded = 0;
  private statsAt = 0;
  private statsReceived = 0;
  private statsDecoded = 0;

  constructor(
    url: string,
    connectOpts: ConnectOptions,
    cb: FacePipelineCallbacks,
    transportFactory: ViewerTransportFactory = (u, o) => new LocalViewerTransport(u, o),
    // Given, the face reports behind the room view's gate (docs/97 D7).
    telemetry: CallReporterDeps<FaceStats> | null = null,
  ) {
    this.url = url;
    this.connectOpts = connectOpts;
    this.cb = cb;
    this.transportFactory = transportFactory;
    this.reporter = telemetry === null ? null : new CallReporter<FaceStats>('viewer', 'camera', telemetry);
  }

  // Rejects when the session never connected; everything built is released
  // first, and onEnded does not fire for it.
  async start(): Promise<void> {
    this.dialAt = performance.now();
    this.statsAt = this.dialAt;
    // The stages exist before the transport connects: the relay primes a
    // joining viewer with the cached keyframe at once.
    this.decoder = this.newDecoder();
    this.reorder = new ReorderBuffer((frame) => this.decodeReleased(frame), () => performance.now(), {
      onRestart: () => this.reassembler?.noteRestart(),
      isDeltaFrame: (frameId) => this.reassembler?.sawDelta(frameId) ?? false,
      // docs/93 D11: the live edge, whatever the page's playback settings say.
      playoutOffsetMs: () => 0,
      decodeLeadMs: () => 0,
      resilient: () => false,
    });
    this.reassembler = new Reassembler({
      onConfig: (config) => this.maybeApplyConfig(config),
      onFrame: (frame) => {
        this.framesReceived++;
        if (frame.keyframe) {
          this.reorder?.pushKeyframe({ frameId: frame.frameId, timestampUs: frame.timestampUs, config: null, data: frame.data });
        } else {
          this.reorder?.pushDelta({ frameId: frame.frameId, timestampUs: frame.timestampUs, data: frame.data });
        }
      },
    });
    const transport = this.transportFactory(this.url, this.connectOpts);
    this.transport = transport;
    try {
      await transport.connect({
        onDatagram: (dgram) => {
          if (!this.ended) this.reassembler?.push(dgram);
        },
        onKeyframe: (kf) => {
          if (this.ended) return;
          // Keyframes bypass the reassembler: keep its late-delta watermark in
          // step, or a restarted camera's deltas would all read as late.
          this.reassembler?.noteStreamKeyframe(kf.frameId);
          this.framesReceived++;
          this.reorder?.pushKeyframe({ frameId: kf.frameId, timestampUs: kf.timestampUs, config: kf.config, data: kf.data });
        },
        // The one signal that carries the close code.
        onClosed: (info: TransportClosedInfo) => this.end(info.closeCode ?? null, false),
        onTelemetryHello: (hello) => {
          if (!this.ended) this.reporter?.hello(hello);
        },
        onTelemetryEndpoint: (url) => this.reporter?.endpoint(url),
      });
    } catch (e) {
      this.ended = true;
      this.release();
      this.reporter?.end();
      throw e;
    }
    // The session can end inside connect() (accepted, then closed).
    if (this.ended) return;
    this.tick = setInterval(() => this.onTick(), REORDER_TICK_MS);
    if (this.reporter !== null) this.statsTimer = setInterval(() => this.reportStats(), FACE_STATS_MS);
  }

  // Closes the session and the decoder. Fires onEnded once, as every ending
  // does.
  async stop(): Promise<void> {
    this.end(null, false);
  }

  private end(closeCode: number | null, fatal: boolean): void {
    if (this.ended) return;
    this.ended = true;
    this.release();
    this.reporter?.end(fatal ? 'not playable' : closeCode === null ? 'closed' : String(closeCode));
    this.cb.onEnded({ closeCode, fatal });
  }

  // The once-a-second FaceStats. Rates are over the time since the last one.
  private reportStats(): void {
    if (this.ended || this.reporter === null || !this.reporter.active) return;
    const now = performance.now();
    const elapsed = (now - this.statsAt) / 1000 || FACE_STATS_MS / 1000;
    const rate = (n: number) => Math.round((n / elapsed) * 10) / 10;
    const r = this.reorder?.getStats();
    const stats: FaceStats = {
      receivedFps: rate(this.framesReceived - this.statsReceived),
      decodedFps: rate(this.framesDecoded - this.statsDecoded),
      framesDecoded: this.framesDecoded,
      droppedFrames: r ? r.deltasDropped + r.keyframeWaitDrops + r.lateFramesDropped : 0,
      ...(this.firstFrameMs === null ? {} : { firstFrameMs: this.firstFrameMs }),
    };
    this.statsAt = now;
    this.statsReceived = this.framesReceived;
    this.statsDecoded = this.framesDecoded;
    this.reporter.sample(stats);
  }

  private release(): void {
    if (this.tick !== null) clearInterval(this.tick);
    this.tick = null;
    if (this.statsTimer !== null) clearInterval(this.statsTimer);
    this.statsTimer = null;
    this.transport?.close();
    this.transport = null;
    const decoder = this.decoder;
    this.decoder = null;
    if (decoder) void decoder.close();
    this.reassembler = null;
    this.reorder = null;
  }

  private onTick(): void {
    const dec = this.decoder;
    if (this.ended || !dec || !this.reorder) return;
    // Decoder backpressure: stop feeding it and resync at the next keyframe,
    // so the face catches up to live instead of falling behind.
    if (dec.queueSize + this.pendingDecodes > getMaxDecoderQueueSize()) this.reorder.requestResync();
    else this.reorder.tick();
  }

  // ---- Decode --------------------------------------------------------------

  private newDecoder(): Decoder {
    const generation = this.decoderGeneration;
    return new Decoder({
      onDecoded: (decoded) => {
        if (this.ended || generation !== this.decoderGeneration) {
          decoded.frame.close();
          return;
        }
        this.framesDecoded++;
        if (this.firstFrameMs === null) this.firstFrameMs = Math.round(performance.now() - this.dialAt);
        this.cb.onFrame(decoded.frame);
      },
      onError: (e) => this.failDecode(e, generation),
    });
  }

  // The camera embeds its config in every keyframe stream: reconfigure only
  // when it actually changes (another codec after a camera switch).
  private maybeApplyConfig(config: DecoderConfigMessage): void {
    const key = `${config.codec}:${Array.from(config.extradata).join(',')}`;
    if (key === this.lastConfigKey) return;
    this.lastConfigKey = key;
    this.lastConfig = config;
    this.pendingConfig = config;
    this.waitingForKeyframe = true;
  }

  private decodeReleased(frame: ReleasedFrame): void {
    const dec = this.decoder;
    if (!dec || this.ended) return;
    if (frame.config) this.maybeApplyConfig(frame.config);
    if (this.pendingConfig) {
      const config = this.pendingConfig;
      this.pendingConfig = null;
      this.chainDecoderOp(() => dec.configure(this.decoderConfig(config)));
    }
    if (this.waitingForKeyframe && !frame.keyframe) return;
    if (frame.keyframe) this.waitingForKeyframe = false;
    const chunk = new EncodedVideoChunk({
      type: frame.keyframe ? 'key' : 'delta',
      timestamp: Number(frame.timestampUs),
      data: frame.data,
    });
    this.pendingDecodes++;
    this.chainDecoderOp(() => {
      this.pendingDecodes--;
      if (!this.ended) dec.decode(chunk);
    });
  }

  // The config decides the H.264 format, never the frame: an avcC record
  // starts with version 0x01, and Annex-B publishers send empty extradata
  // (ViewerPipeline.feedDecoder has the reasoning).
  private decoderConfig(config: DecoderConfigMessage): VideoDecoderConfig {
    const isAvcc = config.codec.startsWith('avc1') && config.extradata.length > 0 && config.extradata[0] === 0x01;
    let codec = config.codec;
    let extradata = config.extradata;
    if (isAvcc && extradata.length >= 4) {
      extradata = normalizeAvccExtradata(extradata);
      const hex = (b: number) => b.toString(16).toUpperCase().padStart(2, '0');
      codec = `avc1.${hex(extradata[1])}${hex(extradata[2])}${hex(extradata[3])}`;
    }
    return {
      codec,
      ...(isAvcc ? { description: extradata.slice() } : {}),
      optimizeForLatency: true,
      ...(this.preferSoftware ? { hardwareAcceleration: 'prefer-software' as const } : {}),
    };
  }

  private chainDecoderOp(op: () => void | Promise<void>): void {
    const generation = this.decoderGeneration;
    this.decoderChain = this.decoderChain.then(op).catch((e) => {
      this.failDecode(e instanceof Error ? e : new Error(String(e)), generation);
    });
  }

  private failDecode(err: Error, generation: number): void {
    if (this.ended || generation !== this.decoderGeneration) return;
    if (this.preferSoftware) {
      log.info('face: the camera cannot be decoded here:', err.message);
      this.end(null, true);
      return;
    }
    log.info('face: decode error, trying the software decoder:', err.message);
    this.preferSoftware = true;
    const old = this.decoder;
    this.decoderGeneration++;
    this.decoder = this.newDecoder();
    if (old) void old.close();
    this.decoderChain = Promise.resolve();
    this.pendingDecodes = 0;
    this.waitingForKeyframe = true;
    this.pendingConfig = this.lastConfig;
    this.reorder?.requestResync();
  }
}

// The real FacePipelineFactory. `server` is read at every dial, so a face
// dialled after the relay changed follows the room session to it. Every
// attempt reports behind the room view's gate (docs/97 D7).
export function facePipelineFactory(
  server: () => { serverUrl: string; connectOpts: Pick<ConnectOptions, 'certHashHex' | 'certHashes'> },
  telemetry: CallReporterDeps<FaceStats> = {},
): FacePipelineFactory {
  return (broadcastId, ticketHex, cb) => {
    const { serverUrl, connectOpts } = server();
    return new FacePipeline(
      faceSubscribeUrl(serverUrl, broadcastId, ticketHex),
      connectOpts,
      cb,
      (u, o) => new LocalViewerTransport(u, o),
      telemetry,
    );
  };
}
