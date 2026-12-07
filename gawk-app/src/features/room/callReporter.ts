// One media session of a call reporting to telemetry (R93, docs/97 D4–D7): a
// camera publisher (role broadcaster) or a face (role viewer), both with
// `media: "camera"`, the room key and the page's chain. Outside React, so it
// is not useTelemetryCollector; it does the same three things by hand: begin
// on the session's hello, flush when the page is hidden, finish when the
// session ends.
//
// The gate is read at the hello (D4): closed, no collector is even built, so
// nothing is ever sent for this session.

import { getTelemetryUrl } from '../../config';
import { TelemetryCollector, type TelemetryMedia, type TelemetryRole } from '../../lib/telemetry';
import { readVisibility, type VisibilitySample } from '../../lib/visibility';
import type { TelemetryHelloMessage } from '../../transport/wire';
import { adoptAdvertisedUrl, callChainId, callTelemetryAllowed, currentRoomKey } from './telemetryConsent';

export interface CallReporterDeps<T> {
  // The gate, read at the hello. Defaults to the room view's.
  allowed?: () => boolean;
  // The room's HMAC'd key in hex. Defaults to the room store's.
  roomKey?: () => string | null;
  // The seam the tests fake.
  newCollector?: (role: TelemetryRole, media: TelemetryMedia) => TelemetryCollector<T & VisibilitySample>;
}

export class CallReporter<T extends object> {
  private readonly role: TelemetryRole;
  private readonly media: TelemetryMedia;
  private readonly deps: CallReporterDeps<T>;
  private collector: TelemetryCollector<T & VisibilitySample> | null = null;
  // The endpoint races the hello on its own stream: kept until a collector
  // exists to take it.
  private url = '';
  private ended = false;
  private readonly onHidden = () => {
    if (document.visibilityState === 'hidden') this.collector?.flushForUnload();
  };

  constructor(role: TelemetryRole, media: TelemetryMedia, deps: CallReporterDeps<T> = {}) {
    this.role = role;
    this.media = media;
    this.deps = deps;
  }

  // True while a session is being reported.
  get active(): boolean {
    return this.collector?.active ?? false;
  }

  hello(hello: TelemetryHelloMessage): void {
    if (this.ended || this.collector !== null) return;
    if (!(this.deps.allowed ?? callTelemetryAllowed)()) return;
    const collector =
      this.deps.newCollector?.(this.role, this.media) ??
      new TelemetryCollector<T & VisibilitySample>({ url: getTelemetryUrl(), role: this.role, media: this.media });
    this.collector = collector;
    const roomKey = (this.deps.roomKey ?? currentRoomKey)();
    collector.setRoomKey(roomKey);
    collector.setChainId(callChainId(roomKey));
    adoptAdvertisedUrl(collector, this.url);
    collector.begin(hello);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onHidden);
  }

  endpoint(url: string): void {
    this.url = url;
    if (this.collector !== null) adoptAdvertisedUrl(this.collector, url);
  }

  // The tab's visibility is added to every sample, as every collector does.
  sample(stats: T): void {
    this.collector?.sample({ ...stats, ...readVisibility() });
  }

  event(kind: string, detail?: string): void {
    this.collector?.event(kind, detail);
  }

  // The session is over: an `ended` event when there is something to say,
  // the final batch, and nothing more from this reporter.
  end(detail?: string): void {
    if (this.ended) return;
    this.ended = true;
    const collector = this.collector;
    this.collector = null;
    if (collector === null) return;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onHidden);
    if (detail !== undefined) collector.event('ended', detail);
    collector.stop();
  }
}
