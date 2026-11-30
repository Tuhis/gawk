import { log } from '../lib/logger';
import type { HwPreference } from './probe';
import type { CaptureConfig } from './types';

type ConfigVariant = {
  label: string;
  hardwareAcceleration?: HardwareAcceleration;
  latencyMode?: LatencyMode;
};

// The WebCodecs spec only has 'prefer-hardware' | 'prefer-software' | 'no-preference'
// — no way to *require* hardware. But: if we ask for 'prefer-hardware' and
// isConfigSupported returns supported=true, Chrome commits to using HW (it
// returns false when it can't). So probing with prefer-hardware FIRST gives
// us a reasonable answer. If that fails, we drop the hint and the browser
// falls back to whatever it can do — usually software.
const HW_VARIANTS: ConfigVariant[] = [
  { label: 'prefer-hw + realtime', hardwareAcceleration: 'prefer-hardware', latencyMode: 'realtime' },
  { label: 'prefer-hw',            hardwareAcceleration: 'prefer-hardware' },
];
const HINT_FREE_VARIANTS: ConfigVariant[] = [
  { label: 'realtime',             latencyMode: 'realtime' },
  { label: 'default' },
];
const SW_VARIANTS: ConfigVariant[] = [
  { label: 'prefer-sw + realtime', hardwareAcceleration: 'prefer-software', latencyMode: 'realtime' },
  { label: 'prefer-sw',            hardwareAcceleration: 'prefer-software' },
];

// The acceleration tri-state selects which variants the cascade may try:
// 'auto' prefers hardware and silently falls back; 'hardware' refuses to run
// software; 'software' forces it.
export function configVariantsFor(hwPreference: HwPreference): ConfigVariant[] {
  switch (hwPreference) {
    case 'hardware':
      return HW_VARIANTS;
    case 'software':
      return SW_VARIANTS;
    default:
      return [...HW_VARIANTS, ...HINT_FREE_VARIANTS];
  }
}

export type Acceleration = 'hardware' | 'software' | 'unknown';

// Time-based keyframe cadence: a keyframe is forced when the frame timestamp
// is at least the interval past the last keyframe's. Frame-count cadence
// would stretch the GOP to 24s at the ladder's 5 fps rung.
export class KeyframeCadence {
  private intervalUs: number;
  private lastKeyframeTsUs: number | null = null;
  private forced = false;

  constructor(intervalMs: number) {
    this.intervalUs = intervalMs * 1000;
  }

  // Make the next frame a keyframe regardless of cadence. Used on broadcast
  // auto-resume re-attach: the keyframe stream embeds the current
  // DecoderConfig, so one forced keyframe primes a fresh relay pod's caches
  // within ~RTT instead of up to one GOP.
  forceNext(): void {
    this.forced = true;
  }

  shouldKeyframe(timestampUs: number): boolean {
    if (
      this.forced ||
      this.lastKeyframeTsUs === null ||
      timestampUs - this.lastKeyframeTsUs >= this.intervalUs
    ) {
      this.forced = false;
      this.lastKeyframeTsUs = timestampUs;
      return true;
    }
    return false;
  }
}

function classifyAcceleration(
  variant: ConfigVariant,
  resolved: HardwareAcceleration | undefined,
): Acceleration {
  // If the resolved (post-isConfigSupported) config says prefer-software, the
  // browser told us explicitly it went software — trust that over our request.
  if (resolved === 'prefer-software') return 'software';
  if (resolved === 'prefer-hardware') return 'hardware';
  // No resolved answer. Fall back to what we asked for: if we asked for HW
  // and got 'supported: true', Chrome does commit to HW.
  if (variant.hardwareAcceleration === 'prefer-hardware') return 'hardware';
  if (variant.hardwareAcceleration === 'prefer-software') return 'software';
  return 'unknown';
}

export interface EncoderConfigured {
  codec: string;
  variantLabel: string;
  acceleration: Acceleration;
  width: number;
  height: number;
  framerate: number;
  bitrate: number;
}

export interface EncodedFrame {
  chunk: EncodedVideoChunk;
  meta: EncodedVideoChunkMetadata | undefined;
  captureTimestampUs: number;
  encodeStartMs: number;
  encodeEndMs: number;
}

export interface EncoderCallbacks {
  onEncoded: (frame: EncodedFrame) => void;
  onError: (err: Error) => void;
}

export class Encoder {
  private encoder: VideoEncoder;
  private config: CaptureConfig;
  private cadence: KeyframeCadence;
  private captureStartMap = new Map<number, number>();
  private chosenCodec: string | null = null;
  private disposed = false;
  // Frames handed to the browser's encoder that it has not given back yet.
  private inFlight = 0;

  constructor(config: CaptureConfig, callbacks: EncoderCallbacks) {
    this.config = config;
    this.cadence = new KeyframeCadence(config.keyframeIntervalMs);
    this.encoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (this.disposed) return;
        this.inFlight = Math.max(0, this.inFlight - 1);
        const captureTsUs = chunk.timestamp;
        const encodeStartMs = this.captureStartMap.get(captureTsUs) ?? performance.now();
        this.captureStartMap.delete(captureTsUs);
        callbacks.onEncoded({
          chunk,
          meta,
          captureTimestampUs: captureTsUs,
          encodeStartMs,
          encodeEndMs: performance.now(),
        });
      },
      error: (e) => {
        if (this.disposed) return;
        callbacks.onError(e instanceof Error ? e : new Error(String(e)));
      },
    });
  }

  async configure(): Promise<EncoderConfigured> {
    const attempts: string[] = [];
    let hwRejected = false;
    const hwPreference = this.config.hwPreference ?? 'auto';
    const variants = configVariantsFor(hwPreference);
    for (const codec of this.config.codecPreferences) {
      for (const variant of variants) {
        const encoderConfig: VideoEncoderConfig = {
          codec,
          width: this.config.width,
          height: this.config.height,
          bitrate: this.config.bitrate,
          framerate: this.config.framerate,
          ...(variant.latencyMode ? { latencyMode: variant.latencyMode } : {}),
          ...(variant.hardwareAcceleration ? { hardwareAcceleration: variant.hardwareAcceleration } : {}),
        };
        try {
          const support = await VideoEncoder.isConfigSupported(encoderConfig);
          if (support.supported) {
            const finalConfig = support.config ?? encoderConfig;
            const acceleration = classifyAcceleration(variant, finalConfig.hardwareAcceleration);
            // Hardware-only mode: a supported=true that the browser resolved
            // to software is a refusal, not a fallback.
            if (hwPreference === 'hardware' && acceleration !== 'hardware') {
              attempts.push(`${codec}/${variant.label}: resolved software under hardware-only`);
              continue;
            }
            this.encoder.configure(finalConfig);
            this.chosenCodec = codec;
            if (hwRejected && acceleration !== 'hardware') {
              // Firefox's WebCodecs VideoEncoder is software-only — browser
              // HW-acceleration settings don't change this. Say so once here
              // so a software session is explainable from the console alone.
              log.info(
                'Hardware encoding unavailable (every prefer-hardware config was rejected); encoding in software.',
              );
            }
            log.info(
              `Encoder accepted ${codec} with variant "${variant.label}" (${acceleration}); resolved config:`,
              finalConfig,
            );
            return {
              codec,
              variantLabel: variant.label,
              acceleration,
              width: this.config.width,
              height: this.config.height,
              framerate: this.config.framerate,
              bitrate: this.config.bitrate,
            };
          }
          attempts.push(`${codec}/${variant.label}: unsupported`);
          if (variant.hardwareAcceleration === 'prefer-hardware') hwRejected = true;
        } catch (e) {
          attempts.push(`${codec}/${variant.label}: ${e instanceof Error ? e.message : String(e)}`);
          if (variant.hardwareAcceleration === 'prefer-hardware') hwRejected = true;
        }
      }
    }
    log.error('All encoder configs rejected. Attempts:', attempts);
    const at = `${this.config.width}x${this.config.height}@${this.config.framerate}`;
    if (hwPreference === 'hardware') {
      // The refusal is the point of hardware-only mode: never silently run
      // software against it — tell the broadcaster what to change instead.
      throw new Error(
        `Hardware encoding required, but no codec resolved hardware at ${at}. Pick a lower resolution/framerate or switch acceleration back to auto.`,
      );
    }
    throw new Error(
      `No codec / config combination supported at ${at}. See console for full list.`,
    );
  }

  get codec(): string | null {
    return this.chosenCodec;
  }

  forceNextKeyframe(): void {
    this.cadence.forceNext();
  }

  encode(frame: VideoFrame): boolean {
    if (this.encoder.state !== 'configured') return false;
    if (this.encoder.encodeQueueSize > 2) return false;
    const keyFrame = this.cadence.shouldKeyframe(frame.timestamp);
    this.captureStartMap.set(frame.timestamp, performance.now());
    this.encoder.encode(frame, { keyFrame });
    this.inFlight++;
    return true;
  }

  get queueSize(): number {
    return this.encoder.encodeQueueSize;
  }

  // Frames the codec itself is holding: taken off the queue and not given
  // back. A realtime encoder holds one or two. Firefox's software H.264
  // holds 15–20 whatever latencyMode says, while its queue stays short
  // (docs/93 D31), so this is what tells that apart from an encoder that is
  // merely slow, whose frames wait in the queue instead.
  get held(): number {
    return Math.max(0, this.inFlight - this.encoder.encodeQueueSize);
  }

  // Immediate teardown for the mid-stream ladder-change path: no flush —
  // in-flight frames are deliberately dropped (drops over stalls), and any
  // late callbacks from the browser are suppressed so a dying encoder can't
  // fail the pipeline that already replaced it.
  dispose(): void {
    this.disposed = true;
    if (this.encoder.state !== 'closed') this.encoder.close();
    this.captureStartMap.clear();
  }

  async close(): Promise<void> {
    try {
      if (this.encoder.state === 'configured') await this.encoder.flush();
    } catch {
      // flush can throw during shutdown races — ignore
    }
    if (this.encoder.state !== 'closed') this.encoder.close();
    this.captureStartMap.clear();
  }
}

export async function probeHardwareSupport(
  codecs: string[],
  width: number,
  height: number,
  framerate: number,
): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoEncoder.isConfigSupported !== 'function') {
    return false;
  }
  for (const codec of codecs) {
    try {
      const support = await VideoEncoder.isConfigSupported({
        codec,
        width,
        height,
        bitrate: 1_000_000,
        framerate,
        hardwareAcceleration: 'prefer-hardware',
      });
      if (support.supported && support.config?.hardwareAcceleration !== 'prefer-software') {
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

