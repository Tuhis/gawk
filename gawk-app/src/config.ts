// Runtime configuration for the static SPA. The gawk-app Helm chart renders a
// `/config.js` (a ConfigMap mounted over the shipped default) that sets
// `window.__GAWK_CONFIG__` before the app bundle runs — so deploy-time flags
// reach the frontend without rebuilding the image or adding a server endpoint.
// The shipped default (public/config.js) is empty, so dev + un-configured
// installs fall back to the defaults below.

export interface GawkRuntimeConfig {
  // Where this deployment's relay lives, e.g. "https://relay.example.com:4433".
  // Unset falls back to transportStore's origin-derived default, which keeps
  // local dev (localhost:5173 → localhost:4433) working with no config.
  relayUrl?: string;

  // The relay requires a pre-shared publish secret (server started with
  // -publish-secret). When true, the broadcaster asks for it on "Start a
  // stream". Default false.
  requirePublishSecret?: boolean;
  
  // The maximum number of frames the viewer's WebCodecs VideoDecoder will queue
  // before it starts dropping frames until the next keyframe.
  maxDecoderQueueSize?: number;

  // The playout floor a Deep buffer viewer holds, in ms, and the value it asks
  // the relay to back (the relay chart's config.dvrWindow clamps it).
  // Default 3000.
  dvrBufferMs?: number;

  // Terms version. Bumping it re-prompts every broadcaster; empty/unset falls
  // back to BUNDLED_TERMS_VERSION. A date stamp is the recommended form.
  termsVersion?: string;

  // Substituted into the bundled default terms text so an operator gets
  // correct attribution + a contact point without editing prose. Empty/unset
  // shows neutral placeholders. Ignored when a full body override is supplied.
  operatorName?: string;
  operatorContact?: string;

  // Where telemetry batches are POSTed. The default is a same-origin path,
  // which lets the unload `sendBeacon` flush work without a CORS preflight;
  // another origin must answer preflights itself. Whether anything is sent at
  // all is decided by the relay (the telemetry hello), not by this value.
  telemetryUrl?: string;

  // Optional full-body terms override. When set, the terms page renders this
  // document (fetched on route open, sanitized) instead of the bundled
  // default. Recommended shape: "/terms.html", a ConfigMap-mounted static
  // asset (see the gawk-app chart). An absolute URL is allowed.
  termsUrl?: string;

  // Whether this UI may talk to relays other than its own (the server picker
  // and ?relay= links). Default true; false hides the picker and ignores
  // ?relay= with a quiet note.
  allowCustomRelays?: boolean;

  // Whether the broadcast pages offer the desktop app (R67, docs/69 D7):
  // "Open in the desktop app", the room's "…or in the desktop app", the
  // remembered "always" and `?desktop=1` links. Default true; false hides
  // all of it, for a deployment whose users shouldn't be pointed at the
  // official desktop builds.
  desktopHandoff?: boolean;

  // R91 (docs/95 D4): whether the start page offers "Start a call". The
  // relay must run -room-calls (and -room-cameras) for a call to start: the
  // app cannot ask it before connecting, so the deployment says so here.
  // Default false, as the relay's flag is.
  startCalls?: boolean;

  // R97 (docs/100 D15): whether the start card offers "Ask before people
  // join". The relay must be one that knows Ask to join (R97 or later): an
  // older one ignores `ask=1` and mints an open call, which the app then
  // says on the invite card. Default false.
  askToJoin?: boolean;

  // Hex SHA-256 of a local stack's self-signed relay certificate (rendered by
  // dev/config-gen.sh), so #/view/{id} works in a fresh profile. Read only in a
  // dev environment and deliberately not a chart value: a production
  // deployment that needs it has a TLS problem, not a missing knob.
  devCertHashHex?: string;

  // R74 (docs/76 §6.1 item 6): hex SHA-256 hashes of the configured relay's
  // pinned self-signed certificate DER, current and next across a rolling
  // rotation. A PoP's generated /app/config.js sets it beside a LAN-address
  // relayUrl. Applies to relayUrl (the default server) only and, unlike
  // devCertHashHex, is NOT dev-gated: the named tier serves /app/ from a real
  // hostname.
  relayCertHashes?: string[];

  // Optional server directory JSON the picker offers, fetched when the picker
  // opens, never at boot. Same-origin recommended; a cross-origin URL must
  // serve CORS itself.
  serverDirectoryUrl?: string;

  // R33 (docs/83 §6, OD4): the base URL of this deployment's
  // gawk-whip-gateway, e.g. "https://whip.example.com". OBS is pointed at
  // `${whipGatewayUrl}/whip` and the OBS page polls `/whip/status` on it.
  // The gateway publishes only to this deployment's own relay. Unset/empty
  // ⇒ no OBS way in, and #/broadcast/obs says the server takes no OBS.
  whipGatewayUrl?: string;
}

declare global {
  interface Window {
    __GAWK_CONFIG__?: GawkRuntimeConfig;
  }
}

// Where the config lives: `window` in a page, the worker's own global scope
// (`self`) in a Web Worker. A worker has no `window`, so config.js never runs
// there; the main thread hands it the page's config at init and the worker
// installs it with installRuntimeConfig. Getters read it on every call, so a
// value read after init is the deployment's, never the default.
function configScope(): { __GAWK_CONFIG__?: GawkRuntimeConfig } {
  return typeof window !== 'undefined' ? window : (globalThis as { __GAWK_CONFIG__?: GawkRuntimeConfig });
}

export function getRuntimeConfig(): GawkRuntimeConfig {
  return configScope().__GAWK_CONFIG__ || {};
}

// Worker side of the hand-over: the config the main thread read from its
// window (getRuntimeConfig there), sent in the worker's init message.
export function installRuntimeConfig(config: GawkRuntimeConfig | undefined): void {
  configScope().__GAWK_CONFIG__ = config ?? {};
}

// The relay this deployment talks to, or '' when nothing is configured — in
// which case transportStore falls back to its origin-derived default. Kept
// here rather than in transportStore so every runtime knob has one home, and
// so the "empty string counts as unset" rule is the same as every other
// getter's (the ConfigMap renders "" rather than omitting the key).
export function getRelayUrl(): string {
  const v = getRuntimeConfig().relayUrl;
  return (typeof v === 'string' && v.trim()) || '';
}

export function requiresPublishSecret(): boolean {
  const config = getRuntimeConfig();
  if (config.requirePublishSecret !== undefined) {
    return config.requirePublishSecret;
  }
  return isDevEnvironment();
}

export function getMaxDecoderQueueSize(): number {
  const config = getRuntimeConfig();
  if (config.maxDecoderQueueSize !== undefined) {
    return config.maxDecoderQueueSize;
  }
  // Enough to absorb a decoder briefly one burst behind instead of cycling
  // overflow → drop to keyframe → GOP wait; at worst ~330 ms at 30 fps, less
  // than a 500 ms GOP recovery.
  return 10;
}

// A missing key allows other relays, so shared ?relay= links work on installs
// whose operator configured nothing.
export function allowCustomRelays(): boolean {
  const v = getRuntimeConfig().allowCustomRelays;
  return v === undefined ? true : v;
}

// A missing key offers the desktop app, like allowCustomRelays.
export function desktopHandoffEnabled(): boolean {
  const v = getRuntimeConfig().desktopHandoff;
  return v === undefined ? true : v;
}

// A missing key offers no calls: the relay's -room-calls is off by default,
// and a link that always fails is worse than no link (docs/95 D4).
export function startCallsEnabled(): boolean {
  return getRuntimeConfig().startCalls === true;
}

// A missing key offers no Ask to join on the start card (docs/100 D15): a
// deployment turns it on once its relay knows the setting.
export function askToJoinEnabled(): boolean {
  return getRuntimeConfig().askToJoin === true;
}

// '' when unset: no directory section in the picker.
export function getServerDirectoryUrl(): string {
  const v = getRuntimeConfig().serverDirectoryUrl;
  return (typeof v === 'string' && v.trim()) || '';
}

// The gateway base URL without a trailing slash, or '' when unset (no OBS
// ingest on this deployment).
export function getWhipGatewayUrl(): string {
  const v = getRuntimeConfig().whipGatewayUrl;
  return ((typeof v === 'string' && v.trim()) || '').replace(/\/+$/, '');
}

// The URL OBS's Settings → Stream → Server takes, or '' when unset.
export function getWhipUrl(): string {
  const base = getWhipGatewayUrl();
  return base === '' ? '' : `${base}/whip`;
}

// The D9 status endpoint for the presenting key, or '' when unset.
export function getWhipStatusUrl(): string {
  const base = getWhipGatewayUrl();
  return base === '' ? '' : `${base}/whip/status`;
}

// "Debug build" per the product spec = running locally. Vite dev mode, or a
// production bundle served from a loopback host. Gates the developer-only
// settings (server URL, dev cert hash) so real users never see them.
export function isDevEnvironment(): boolean {
  if (import.meta.env.DEV) return true;
  if (typeof window === 'undefined') return false;
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

// The local stack's relay certificate hash, or '' outside a dev environment:
// a bundle served from a real hostname must never present a configured hash.
export function getDevCertHashHex(): string {
  if (!isDevEnvironment()) return '';
  const v = getRuntimeConfig().devCertHashHex;
  return (typeof v === 'string' && v.trim()) || '';
}

// The configured relay's pinned hashes (relayCertHashes), trimmed and
// lowercased, junk entries dropped; [] when unset. Not dev-gated.
export function getRelayCertHashes(): string[] {
  const v = getRuntimeConfig().relayCertHashes;
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const h of v) {
    if (typeof h !== 'string') continue;
    const clean = h.trim().toLowerCase();
    if (clean !== '' && !out.includes(clean)) out.push(clean);
  }
  return out;
}

export const DEFAULT_DVR_BUFFER_MS = 3000;
// The relay downgrades anything under a second, so asking for less is plain
// carrier delivery by another name.
export const MIN_DVR_BUFFER_MS = 1000;
export const MAX_DVR_BUFFER_MS = 30000;

// The Deep buffer floor, clamped to what a viewer can hold and a relay can
// plausibly back.
export function getDvrBufferMs(): number {
  const v = getRuntimeConfig().dvrBufferMs;
  if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_DVR_BUFFER_MS;
  return Math.min(Math.max(Math.round(v), MIN_DVR_BUFFER_MS), MAX_DVR_BUFFER_MS);
}

// Relative, so no CORS, second DNS name or certificate is involved.
export const DEFAULT_TELEMETRY_URL = '/api/telemetry/v1/ingest';

export function getTelemetryUrl(): string {
  const v = getRuntimeConfig().telemetryUrl;
  return (typeof v === 'string' && v.trim()) || DEFAULT_TELEMETRY_URL;
}

// Where this software comes from. Deliberately a constant and NOT a runtime
// knob: it points at the project every deployment is built from, not at the
// deployment — a fork that wants its own link edits it in the fork.
export const SOURCE_URL = 'https://github.com/Tuhis/gawk';

// The project site and its downloads (the native broadcasters). Constants for
// the same reason as SOURCE_URL.
export const SITE_URL = 'https://tuhis.github.io/gawk/';
export const SITE_DOWNLOAD_URL = `${SITE_URL}#download`;

// The terms version baked into this release; config.termsVersion overrides it
// to re-prompt broadcasters after a meaningful edit. 2026-10-13: Section 6
// gained the automated-screening paragraph (R40, docs/71 D13). 2026-11-29:
// the terms cover room cameras and say cameras are screened (R89, docs/93
// D23). 2026-12-24: Section 6 states zero tolerance for objectionable
// content and abusive users, and how Report and Block work (R100, docs/103
// §5.8, OD20).
export const BUNDLED_TERMS_VERSION = '2026-12-24';

// Empty string counts as unset — the ConfigMap renders an empty default rather
// than duplicating the version constant, so an un-configured install falls
// back to the bundled version here.
export function getTermsVersion(): string {
  const v = getRuntimeConfig().termsVersion;
  return (typeof v === 'string' && v.trim()) || BUNDLED_TERMS_VERSION;
}

// Neutral fallback when an operator hasn't set a name — the bundled text still
// reads correctly ("operated by the operator of this deployment").
export function getOperatorName(): string {
  const v = getRuntimeConfig().operatorName;
  return (typeof v === 'string' && v.trim()) || 'the operator of this deployment';
}

// Null when unconfigured, so the contact clause can degrade gracefully rather
// than print an empty address.
export function getOperatorContact(): string | null {
  const v = getRuntimeConfig().operatorContact;
  return (typeof v === 'string' && v.trim()) || null;
}

// Null when unconfigured ⇒ the terms page renders the bundled default and
// never issues a network request (keeps the app's boot path fetch-free).
export function getTermsUrl(): string | null {
  const v = getRuntimeConfig().termsUrl;
  return (typeof v === 'string' && v.trim()) || null;
}
