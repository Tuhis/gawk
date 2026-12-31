#!/usr/bin/env node
// The R20 browser E2E harness (docs/25 Decisions 4–6): a real Chromium viewer
// decoding real relayed frames, verdict read from the viewer's own
// diagnostics. Two modes:
//
//   node run.mjs              tier 1 — owns the whole stack: spawns
//                             gawk-server (-dev-cert), gawk-pubsim, and
//                             `vite preview`, then drives the browser and
//                             also asserts the relay side via the ops
//                             endpoint (/statusz).
//   node run.mjs --external   tier 2 — the relay already runs elsewhere
//                             (kind); takes GAWK_E2E_URL + GAWK_E2E_CERT_HASH
//                             + GAWK_E2E_ID, spawns only `vite preview` and
//                             the browser. Relay-side assertions live in
//                             cluster-assert.sh (per pod).
//   node run.mjs --browser-broadcast
//                             Z5 — the browser publishes instead of pubsim:
//                             a second Chromium drives the production
//                             broadcaster surface, capturing an animated tab
//                             granted headlessly via
//                             --auto-select-tab-capture-source-by-title
//                             (the Z5 spike found screen capture works but
//                             delivers black frames in headless — tab
//                             capture delivers real pixels). Asserts the
//                             encode funnel from the broadcaster's own
//                             diagnostics, then runs the unchanged viewer
//                             scenario against the minted ID.
//   node run.mjs --rooms      R42 RM4/RM5 (docs/44 §9) — the room view against
//                             a real relay with -rooms and two gawk-pubsim
//                             publishers (one mints the room, one attaches):
//                             the grid shows both tiles advancing, a number
//                             key focuses one, hiding one under Choose
//                             closes its /subscribe sessions only and None
//                             closes every one (R86, asserted on the relay's
//                             per-broadcast subscriber count while the room's
//                             control session stays), Leave. Skips cleanly
//                             when the pubsim binary predates -room-new.
//   node run.mjs --rooms-gated
//                             R42 D8 — the gated static room, browser end to
//                             end: the Z5 browser broadcaster joins a
//                             -rooms-file room whose attach secret it does
//                             NOT have, and must SAY so (the relay really
//                             withholds ATTACH_OK, the room really lists the
//                             participant with no attachment); then the
//                             secret typed in the room re-dials and the
//                             stream really attaches. The gated state sends
//                             no command, so only a real relay proves the
//                             flag — the unit tests can only fake the
//                             snapshot. Last, Leave must take the stream
//                             out of the room (the relay keeps attachments
//                             across a session end) with the broadcast still
//                             live.
//   node run.mjs --screening-notice
//                             R40 CF7 (docs/71 D13) — the relay runs with
//                             -screening-notice, the server picker's probe
//                             must mark the deployment's row "Content
//                             screening", and the Z5 browser broadcaster must
//                             go LIVE with nothing about it on its screen. The
//                             --browser-broadcast pass is the control: no
//                             flag, no mark.
//   node run.mjs --pop-switch
//                             R74 PP14 (docs/76 item 43) — runs
//                             pop-switch.mjs, which owns its own stack (a
//                             home gawk-server with -pops, a linked
//                             gawk-relay on the host's private address,
//                             pubsim publishing to home): a viewer with Local
//                             Network Access granted follows home's offer
//                             to the PoP with one freeze of at most 1 s, and
//                             with it denied stays on home. Remaining
//                             arguments (--allow-skip) are passed through.
//   node run.mjs --part-of-screen
//                             R102 (docs/105 PA2): a browser broadcaster
//                             shares part of a screen, moves it and resizes
//                             it. The source is green inside the area and red
//                             outside, and all red while the editor is open,
//                             as if gawk's page were inside the area. No red
//                             may ever be encoded or shown to the viewer.
//   node run.mjs --area-crop
//                             R102 (docs/105 PA0): the #/debug/area-crop page
//                             itself. It must pass this Chromium's encoder,
//                             and fail one made to ignore the crop. Then the
//                             --part-of-screen pass with the switch on.
//   node run.mjs --area-crop-wide
//                             The same page's third check: two ways to send an
//                             area over 1920 pixels wide at 1080p without a
//                             copy. Again with an encoder that ignores the
//                             crop, which must be noticed.
//   node run.mjs --muxer-check
//                             R22 MF1 (docs/27 Decision 10) — the production
//                             fMP4 muxer's output must PLAY in a real Chrome
//                             MediaSource <video> (frames present, currentTime
//                             advances). Standalone: no relay, publisher or
//                             preview — rolldown-bundles the in-page driver
//                             (gawk-app/src/e2e/muxer-check-entry.ts) and runs
//                             it in headless Chrome. Fast (~10 s); the iPhone
//                             native *presentation* stays manual (MF5), this
//                             proves the bytes are real media.
//
// Environment (all optional in tier 1):
//   GAWK_E2E_SERVER_BIN  path to gawk-server        (default e2e/bin/gawk-server)
//   GAWK_E2E_PUBSIM_BIN  path to gawk-pubsim        (default e2e/bin/gawk-pubsim)
//   GAWK_E2E_CHROME      Chrome/Chromium executable (default: first of the
//                        usual system locations)
//   GAWK_E2E_APP_DIR     built gawk-app checkout    (default ../gawk-app)
//   GAWK_E2E_RELAY_PORT / GAWK_E2E_OPS_PORT / GAWK_E2E_PREVIEW_PORT
//   GAWK_E2E_URL / GAWK_E2E_CERT_HASH / GAWK_E2E_ID / GAWK_E2E_OPS  (external)
//
// Assertions are flow-shaped, never rate-shaped (Decision 6): a contended
// 2-core CI runner cannot promise 30 fps, but it can promise that frames
// arrive, decode, and render, and that drops stay bounded.

import { spawn, spawnSync } from 'node:child_process';
import dgram from 'node:dgram';
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// Overridable so CI steps running both modes keep their failure artifacts
// apart (the file names inside overlap).
const OUT = join(HERE, process.env.GAWK_E2E_OUT_DIR ?? 'out');
const EXTERNAL = process.argv.includes('--external');
const BROWSER_BROADCAST = process.argv.includes('--browser-broadcast');
const PART_OF_SCREEN = process.argv.includes('--part-of-screen');
const AREA_CROP = process.argv.includes('--area-crop');
const AREA_CROP_WIDE = process.argv.includes('--area-crop-wide');
const MUXER_CHECK = process.argv.includes('--muxer-check');
// R74 (docs/76 item 43): the local relay switch. Delegated to pop-switch.mjs,
// which needs a stack of its own (home with -pops, a linked PoP).
const POP_SWITCH_CHECK = process.argv.includes('--pop-switch');
// R28 (docs/33): the telemetry pass. Off by default — it starts a fourth
// process and spends ~20 s of dwell waiting for a real batch to flush, so it
// is its own CI step rather than a tax on every viewer run.
const TELEMETRY_CHECK = process.argv.includes('--telemetry');
// R42 (docs/44 §9 RM4/RM5): the rooms pass. Its own mode like --telemetry —
// it needs the relay started with -rooms and two publishers of its own.
const ROOMS_CHECK = process.argv.includes('--rooms');
// R42 (docs/44 D8, §11.1): the gated static room. Its own mode too — the
// relay needs a -rooms-file source, and the publisher has to be the BROWSER
// (the state only exists for a participant that brought a stream of its own).
const ROOMS_GATED_CHECK = process.argv.includes('--rooms-gated');
// R40 (docs/71 D13, CF7): a server's content screening. Its own mode — the
// relay needs -screening-notice — and the --browser-broadcast pass is the
// control: its relay runs without it, so the server picker shows no mark.
const SCREENING_NOTICE_CHECK = process.argv.includes('--screening-notice');
// The mark and its tooltip, restated from gawk-app/src/features/servers/
// screening.ts: the harness asserts what a broadcaster reads, not what the
// code imports.
const SCREENING_LABEL = 'Content screening';
const SCREENING_NOTICE_TEXT = 'This server automatically screens streams for explicit content.';
// The gated room the pass writes into that file. The code follows the
// broadcast-ID alphabet like every room code; the secret is a fixture, not a
// credential — it never leaves this harness's temp file.
const GATED_ROOM_CODE = 'GATED1';
const GATED_ROOM_SECRET = 'e2e-attach-secret';

const RELAY_PORT = Number(process.env.GAWK_E2E_RELAY_PORT ?? 4433);
const OPS_PORT = Number(process.env.GAWK_E2E_OPS_PORT ?? 2112);
const TM_INGEST_PORT = Number(process.env.GAWK_E2E_TM_INGEST_PORT ?? 8090);
const TM_READ_PORT = Number(process.env.GAWK_E2E_TM_READ_PORT ?? 8091);
const PREVIEW_PORT = Number(process.env.GAWK_E2E_PREVIEW_PORT ?? 4173);
const APP_DIR = resolve(HERE, process.env.GAWK_E2E_APP_DIR ?? '../gawk-app');
const SERVER_BIN = resolve(HERE, process.env.GAWK_E2E_SERVER_BIN ?? 'bin/gawk-server');
const PUBSIM_BIN = resolve(HERE, process.env.GAWK_E2E_PUBSIM_BIN ?? 'bin/gawk-pubsim');
const TELEMETRY_BIN = resolve(HERE, process.env.GAWK_E2E_TELEMETRY_BIN ?? 'bin/gawk-telemetry');
const APP_URL = `http://127.0.0.1:${PREVIEW_PORT}`;
// ~5 s between the two diagnostics captures (Decision 6: "sustained").
const SAMPLE_GAP_MS = 5000;

// R28: the collector flushes every 10 s (FLUSH_INTERVAL_MS in
// gawk-app/src/lib/telemetry.ts), so a pass that watched for less than that
// would assert on a batch that was never due. 25 s buys two flushes — one to
// prove the periodic path, one so a single unlucky one is not the whole
// result.
const TELEMETRY_DWELL_MS = 25_000;
// A fixed, obviously-fake fleet key. It is a TEST key in a loopback harness;
// the point it proves is that both ends derive the same tokens from the same
// value, which any 32 bytes shows equally well.
const TELEMETRY_KEY = 'e2e'.padEnd(64, '0');
// The viewer-side decoded-fps floor (Decision 6: flow, not performance). Kept
// well below the 30 fps source rate — a contended 2-core CI runner cannot
// promise the source rate, only that frames keep flowing. Lowered 10 → 8 after
// the runner narrowly missed 10 on otherwise-healthy runs.
const DECODED_FPS_FLOOR = 8;
// Encoded frames the browser broadcaster must produce before its first
// diagnostics capture — a progress gate on encoder warm-up, deliberately not
// a rate gate (that would pre-assert what assertBroadcastFlow() checks).
// Calibrated from a real CI run: the 2-core runner ramps through 2–16 fps for
// ~3.5 s, by which point it has encoded ~28 frames; a fast local box passes 30
// in ~0.5 s.
const WARMUP_FRAMES = 30;
// Up to this many *retries* of the viewer scenario (so MAX_VIEWER_RETRIES + 1
// total attempts) when its flow assertions don't hold — the fps floor above is
// a soft, runner-load-sensitive signal, so one narrow miss must not fail the
// run. Each retry relaunches the browser but never the relay or the publisher
// (Decision 8). Retries are logged loudly: recurring attempt-1 failures are
// findings for docs/25, not noise.
const MAX_VIEWER_RETRIES = 5;
// Extra settle for the R21 deep-buffer pass, on top of the standard one: the
// mode presents a playout offset (3 s) behind arrival, so the median window
// needs that long again of *decoded* samples before the fps floors mean
// anything. Sized to fill medianRecent's ≤6-sample (3 s) window twice over.
const DEEP_BUFFER_SETTLE_MS = 6000;
// The deep-buffer pass's deployment config.dvrBufferMs: deliberately not the
// app's 3000 ms default, so the pass proves the configured value reaches the
// relay from the viewer worker (a worker has no window; it gets the page's
// config at init). The local relay's -dvr-window is raised above it, or the
// grant would clamp to the 3 s default window and hide a wrong request.
const DEEP_BUFFER_CONFIG_MS = 4000;
const DEEP_BUFFER_DVR_WINDOW = '5s';
// The R19 resilient-mode pass (below) runs only in the plain tier-1 mode: the
// relay and publisher are already up there, so it costs one browser session.
// External/cluster mode and the browser-broadcast step spend their budget
// elsewhere (see the pass itself for why).
const RESILIENT_VIEWER_PASS = !EXTERNAL && !BROWSER_BROADCAST;
// R25 (docs/28 NA7): the audio pass. A *second* publisher rather than a flag
// on the first one, deliberately — tier-1's standing assertion is that the
// no-audio path stays intact, and that assertion only means something while a
// video-only broadcast is still running beside this one. Same tier-1-only
// budget rule as the resilient pass.
const AUDIO_VIEWER_PASS = !EXTERNAL && !BROWSER_BROADCAST;
// R29 (docs/34 FP8): the parity pass, and the only tier-1 step that puts the
// browser behind a link that actually loses packets. Everything else here runs
// over a zero-loss loopback, which is exactly the blind spot docs/24 finding 10
// found in R19 — a feature whose entire purpose is loss recovery, with no test
// that loses anything.
const PARITY_VIEWER_PASS = !EXTERNAL && !BROWSER_BROADCAST;
// 5 %, above the ~3 % measured in docs/34 §1: high enough that a 20 s pass
// reliably produces recoveries on a fixture whose deltas are small (few chunks
// per frame means fewer chances to lose one), low enough to stay far from the
// congestion collapse that would turn recovery into a timeout.
const PARITY_LOSS_PERCENT = 5;
// R73 RU8 (docs/75 D11): the uplink-parity pass. The loss moves to leg A —
// publisher → relay — where carrier retransmission cannot reach it, and the
// viewer is a Smoother (reliable carrier) one, so the only repair is the
// parity the relay now writes onto its carrier. Its own publisher, because the
// broadcast it loses on must not be the one assertRelaySide checks for zero
// ingress loss. Same loss rate as the R29 pass, for the same reasons.
const UPLINK_PARITY_PASS = !EXTERNAL && !BROWSER_BROADCAST;
// R30 (docs/35 §12): the striped pass, on its own broadcast — the default
// fixture's ~2–4-chunk deltas sit under one stripe share, so the controller
// correctly engages nothing against it (the designed §5.4 hold). A second
// publisher with `-fixture large` (deltas median 15 chunks) is what makes
// engagement deterministic. Same tier-1-only budget rule as the passes above.
const STRIPE_VIEWER_PASS = !EXTERNAL && !BROWSER_BROADCAST;
// Tier 2 (docs/35 §5.7): in EXTERNAL mode the harness owns no publisher, so
// striping is driven by env instead — the workflow points GAWK_E2E_ID at a
// large-frame broadcast and sets GAWK_E2E_STRIPE=on, and the MAIN pass then
// runs striped. That is the cross-pod claim's first meeting with real
// kube-proxy hashing: the primary and each leg land on whichever pod
// conntrack picks, and the per-leg static filter must compose with the edge
// pull with no coordination at all.
const STRIPE_SEED = process.env.GAWK_E2E_STRIPE || null;
// Fewer retries than the main pass: it runs after a viewer scenario that
// already proved flow on this broadcast, so a failure here is far more likely
// to be the carrier path than runner weather.
const MAX_RESILIENT_RETRIES = 1;
// One hard cap on the whole run — a hung QUIC handshake must fail, not hang.
// The browser-broadcast mode runs two browser scenarios back to back, and the
// viewer scenario can now retry up to MAX_VIEWER_RETRIES times, so the cap
// leaves room for the retries to run before it aborts (still well under the
// CI job's own timeout-minutes). The plain tier-1 mode gets the same headroom
// as browser-broadcast because of its second (resilient) viewer pass.
// The browser-broadcast mode also runs R84's two uplink-outage passes (two
// more broadcasters and viewers, ~40 s each), hence its extra two minutes.
const WATCHDOG_MS = EXTERNAL ? 300_000 : BROWSER_BROADCAST ? 480_000 : 360_000;

// Z5: the tab the headless broadcaster captures. The flag matches by title
// substring, so the value must never be a substring of the app's own title
// ("gawk") — and it isn't, the match direction is tab-title-contains-flag.
const ANIM_TITLE = 'gawk-e2e-motion-source';
// A full-viewport animated canvas: tab capture is damage-driven, so the
// captured tab must keep painting or captureFps reads ~0. Colorful and
// moving so the viewer-side non-black/non-uniform screenshot check holds.
const ANIM_HTML = `<!doctype html><title>${ANIM_TITLE}</title>
<body style="margin:0"><canvas id="c" width="1280" height="720"></canvas>
<script>
const ctx = document.getElementById('c').getContext('2d');
let t = 0;
(function draw() {
  t++;
  const g = ctx.createLinearGradient(0, 0, 1280, 720);
  g.addColorStop(0, 'hsl(' + (t * 3 % 360) + ',90%,55%)');
  g.addColorStop(1, 'hsl(' + ((t * 3 + 180) % 360) + ',90%,45%)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 1280, 720);
  ctx.fillStyle = '#fff';
  ctx.font = '96px monospace';
  ctx.fillText('frame ' + t, 80 + (t % 400), 360);
  requestAnimationFrame(draw);
})();
</script>`;

const children = [];
let watchdog;

function log(msg) {
  console.log(`[e2e] ${msg}`);
}

function fail(msg) {
  throw new Error(msg);
}

function chromePath() {
  const candidates = process.env.GAWK_E2E_CHROME
    ? [process.env.GAWK_E2E_CHROME]
    : [
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
      ];
  for (const c of candidates) if (existsSync(c)) return c;
  fail(`no Chrome found (tried ${candidates.join(', ')}); set GAWK_E2E_CHROME`);
}

// Spawns a child whose stdout+stderr stream to out/<name>.log and into an
// in-memory buffer that waitForLine() greps.
function launch(name, cmd, args, opts = {}) {
  const logPath = join(OUT, `${name}.log`);
  writeFileSync(logPath, `$ ${cmd} ${args.join(' ')}\n`);
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  const entry = { name, child, buf: '', exited: null };
  const sink = (chunk) => {
    entry.buf += chunk;
    appendFileSync(logPath, chunk);
  };
  child.stdout.on('data', sink);
  child.stderr.on('data', sink);
  child.on('exit', (code, signal) => {
    entry.exited = { code, signal };
    log(`${name} exited (code=${code} signal=${signal})`);
  });
  children.push(entry);
  return entry;
}

async function waitForLine(entry, regex, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const m = entry.buf.match(regex);
    if (m) return m[1];
    if (entry.exited) fail(`${entry.name} exited before ${what} (see out/${entry.name}.log)`);
    await sleep(100);
  }
  fail(`timeout waiting for ${what} from ${entry.name}`);
}

async function waitForHttp(url, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const rsp = await fetch(url);
      if (rsp.ok) return;
    } catch {
      // not up yet
    }
    await sleep(200);
  }
  fail(`timeout waiting for ${what} at ${url}`);
}

async function pollFor(fn, timeoutMs, intervalMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await sleep(intervalMs);
  }
  fail(`timeout waiting for ${what}`);
}

function cleanup() {
  for (const { name, child, exited } of children) {
    if (!exited) {
      log(`stopping ${name}`);
      child.kill('SIGTERM');
    }
  }
}

// ---------------------------------------------------------------------------
// Browser scenario
// ---------------------------------------------------------------------------

// dt/dd row lookup in the stats overlay (the gawk-app:verify recipe; CSS
// module classes are hashed, the dt text is the stable handle).
function rowValue(page, label) {
  return page
    .locator('dt')
    .filter({ hasText: new RegExp(`^${label}$`) })
    .locator('xpath=following-sibling::dd')
    .textContent();
}

// Same row, its tooltip: where a value too long for the 320 px panel keeps its
// full form (R16's gate detail, R28's 24-hex session id).
function rowTitle(page, label) {
  return page
    .locator('dt')
    .filter({ hasText: new RegExp(`^${label}$`) })
    .locator('xpath=following-sibling::dd')
    .getAttribute('title');
}

async function captureDiagnostics(page, name) {
  const before = await page.evaluate(() => window.__gawkClipboard.length);
  // The button flips to "Copied" for ~1.8 s after a click.
  await page.getByRole('button', { name: /Copy diagnostics|Copied/ }).click();
  await pollFor(
    () => page.evaluate((n) => window.__gawkClipboard.length > n, before),
    5000,
    100,
    'the diagnostics JSON on the stubbed clipboard',
  );
  const text = await page.evaluate(() => window.__gawkClipboard.at(-1));
  writeFileSync(join(OUT, `${name}.json`), text);
  return JSON.parse(text);
}

function latest(diag) {
  return diag.samples.at(-1).stats;
}

// Median over the last ≤6 samples (~3 s at the 500 ms stats cadence): one bad
// tick on a contended runner must not flip the verdict, but a sustained stall
// still shows.
function medianRecent(diag, key) {
  const vals = diag.samples
    .slice(-6)
    .map((s) => s.stats[key])
    .filter((v) => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (vals.length === 0) return null;
  return vals[Math.floor(vals.length / 2)];
}

// Decision 6's flow-shaped assertions. d1/d2 are the two diagnostics captures
// ~5 s apart; every violation is collected so one run reports them all.
// expectedCodec: exact string for the fixture publisher, RegExp for the
// browser broadcaster (whose codec is negotiated, not fixed).
function assertFlow(d1, d2, expectedCodec = 'avc1.42C00D') {
  const problems = [];
  const check = (ok, msg) => {
    if (!ok) problems.push(msg);
  };

  // Pubsim: the codec is fully determined by the committed fixture's SPS — a
  // mismatch means the config path (or the fixture) changed. Browser
  // broadcaster: any H.264 variant from the negotiation cascade.
  const codecOk =
    expectedCodec instanceof RegExp ? expectedCodec.test(d2.codec) : d2.codec === expectedCodec;
  check(codecOk, `codec = ${d2.codec}, want ${expectedCodec}`);

  for (const [name, d] of [
    ['capture 1', d1],
    ['capture 2', d2],
  ]) {
    // Floors are deliberately far below the 30 fps source rate (Decision 6:
    // flow, not performance).
    const received = medianRecent(d, 'receivedFps');
    const decoded = medianRecent(d, 'decoderFps');
    const rendered = medianRecent(d, 'renderedFps');
    check(received > 0, `${name}: median received fps = ${received}, want > 0`);
    check(decoded >= DECODED_FPS_FLOOR, `${name}: median decoded fps = ${decoded}, want >= ${DECODED_FPS_FLOOR}`);
    check(rendered > 0, `${name}: median rendered fps = ${rendered}, want > 0`);
  }

  const s1 = latest(d1);
  const s2 = latest(d2);
  check(
    s2.timeSinceLastFrameMs != null && s2.timeSinceLastFrameMs < 3000,
    `last frame ${s2.timeSinceLastFrameMs} ms ago, want < 3000`,
  );
  check(
    s2.lastKeyframeAgeMs != null && s2.lastKeyframeAgeMs < 5000,
    `last keyframe ${s2.lastKeyframeAgeMs} ms ago, want < 5000 (fixture GOP is 500 ms)`,
  );

  const growth = (key) => s2[key] - s1[key];
  const completed = growth('framesCompleted');
  check(completed > 0, `no frames completed between the captures`);
  // "Not growing unbounded": more frames must complete than drop, and the
  // awaiting-keyframe discard must not run at the gap-resync-per-GOP
  // signature (~10/s at the fixture cadence — docs/14).
  const dropped = growth('framesDroppedIncomplete') + growth('framesDroppedLate');
  check(
    dropped <= completed,
    `dropped ${dropped} vs completed ${completed} between captures — drops dominate`,
  );
  const awaiting = growth('framesDiscardedAwaitingKey');
  check(awaiting < 30, `${awaiting} frames discarded awaiting keyframe between captures`);
  // Same build on both ends: any unparseable datagram is a real wire bug.
  check(s2.badDatagrams === 0, `viewer counted ${s2.badDatagrams} bad datagrams`);

  if (problems.length > 0) {
    fail(`flow assertions failed:\n  - ${problems.join('\n  - ')}`);
  }
  log(
    `flow ok: received/decoded/rendered ≈ ${medianRecent(d2, 'receivedFps')}/${medianRecent(d2, 'decoderFps')}/${medianRecent(d2, 'renderedFps')} fps, ` +
      `${completed} frames completed between captures`,
  );
}

// The composited-screenshot non-black check (Decision 6 secondary; canvas
// readback is rejected — the R16 finding stands).
function assertNonBlack(pngBuffer) {
  const png = PNG.sync.read(pngBuffer);
  const { width, height, data } = png;
  if (width < 16 || height < 16) fail(`canvas screenshot is ${width}x${height}`);
  let sum = 0;
  let sumSq = 0;
  let max = 0;
  const n = width * height;
  for (let i = 0; i < n * 4; i += 4) {
    const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    sum += luma;
    sumSq += luma * luma;
    if (luma > max) max = luma;
  }
  const mean = sum / n;
  const stddev = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  log(`canvas pixels: mean luma ${mean.toFixed(1)}, stddev ${stddev.toFixed(1)}, max ${max.toFixed(0)}`);
  if (max < 40) fail(`canvas is black (max luma ${max.toFixed(0)})`);
  if (stddev < 8) fail(`canvas is uniform (luma stddev ${stddev.toFixed(1)}) — not video`);
}

function launchBrowser(extraArgs = []) {
  return chromium.launch({
    executablePath: chromePath(),
    headless: true,
    // The sandbox needs user namespaces the runner/container may not have;
    // this is a test harness, not a browsing session.
    args: ['--no-sandbox', ...extraArgs],
  });
}

// R29 FP8: a userspace UDP forwarder that drops a percentage of the packets
// travelling relay → browser. The Go mirror of this lives in
// gawk-server/internal/transport/resilient_loss_test.go; this is the same
// model in Node so the BROWSER path gets exercised under loss too, not only
// the Go client.
//
// One-way on purpose. The client → relay direction is never touched: QUIC
// acknowledgements have to get through for retransmission and congestion
// control to behave, and a lossy downlink with a clean uplink is the shape of
// the mobile links this feature targets (a viewer's uplink carries almost
// nothing).
//
// tc/netem is not an option — CI runners are unprivileged containers with no
// NET_ADMIN — and this is a few dozen lines in-process.
//
// R73 RU8: `uplink: true` turns it around for a PUBLISHER behind the link —
// client → relay is the lossy direction, which is where a broadcaster's
// uplink loses chunks — and setLoss() lets the pass arm it after the
// handshake and disarm it before the publisher says goodbye.
//
// R84 BR4: setOutage({ everyMs, forMs }) drops EVERY packet in the lossy
// direction for forMs out of each everyMs — a radio going away, the burst a
// Smoother viewer cannot ride out on datagrams (docs/88 F4) — and null
// disarms it.
function startLossyLink(relayPort, lossPercent, { uplink = false } = {}) {
  let outage = null;
  const t0 = Date.now();
  const inOutage = () => outage !== null && (Date.now() - t0) % outage.everyMs < outage.forMs;
  const drops = () => inOutage() || rnd() * 100 < lossPercent;
  const front = dgram.createSocket('udp4');
  const peers = new Map(); // "ip:port" of the client → its upstream socket
  let seed = 0x2545f491;
  const rnd = () => {
    // xorshift: deterministic per run and not Math.random(), so a failure is
    // reproducible from the logs rather than a coin flip nobody can re-throw.
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 0xffffffff;
  };

  front.on('message', (msg, rinfo) => {
    const key = `${rinfo.address}:${rinfo.port}`;
    let up = peers.get(key);
    if (!up) {
      up = dgram.createSocket('udp4');
      // The lossy direction. Dropping here rather than on the uplink is what
      // makes every absence at the viewer attributable to this link.
      up.on('message', (reply) => {
        if (!uplink && drops()) return;
        front.send(reply, rinfo.port, rinfo.address);
      });
      peers.set(key, up);
    }
    if (uplink && drops()) return;
    up.send(msg, relayPort, '127.0.0.1');
  });

  return new Promise((resolveLink) => {
    front.bind(0, '127.0.0.1', () => {
      resolveLink({
        port: front.address().port,
        setLoss: (percent) => {
          lossPercent = percent;
        },
        setOutage: (spec) => {
          outage = spec;
        },
        close: () => {
          for (const up of peers.values()) up.close();
          peers.clear();
          front.close();
        },
      });
    });
  });
}

// R29 FP8: what parity actually bought this viewer, from its own diagnostics.
//
// Flow-shaped like every other assertion here (Decision 6): counters that must
// move, never a recovery RATE — the loss is stochastic and a rate threshold on
// a 2-core runner is a flake generator. The claim under test is "parity was
// served, and it repaired frames that would otherwise have been dropped",
// which is a counter question.
function assertParityFlow(d1, d2, { expectParity }) {
  const problems = [];
  const check = (ok, msg) => {
    if (!ok) problems.push(msg);
  };
  const s1 = latest(d1);
  const s2 = latest(d2);

  if (!expectParity) {
    // The opt-down control. Its value is that it proves the relay's
    // per-subscriber filter under a real browser session — the same claim the
    // Go test makes with a synthetic client.
    check(
      (s2.parityChunksReceived ?? 0) === 0,
      `parityChunksReceived = ${s2.parityChunksReceived}, want 0 for a ?parity=0 viewer`,
    );
    check(
      (s2.framesRecoveredByParity ?? 0) === 0,
      `framesRecoveredByParity = ${s2.framesRecoveredByParity}, want 0 without parity`,
    );
    if (problems.length > 0) {
      fail(`parity opt-down assertions failed:\n  - ${problems.join('\n  - ')}`);
    }
    log(
      `parity control: incomplete drops ${s1.framesDroppedIncomplete} → ${s2.framesDroppedIncomplete} ` +
        `over the capture window, with no parity served`,
    );
    return;
  }

  check(s2.parityChunksReceived > 0, `parityChunksReceived = ${s2.parityChunksReceived}, want > 0`);
  // Between the captures the producer must still be emitting: a stream that
  // delivered symbols once and stopped would satisfy the counter above.
  check(
    s2.parityChunksReceived - s1.parityChunksReceived > 0,
    `no parity chunks between the captures (${s1.parityChunksReceived} → ${s2.parityChunksReceived})`,
  );
  // The headline: on a link dropping PARITY_LOSS_PERCENT of the relay's
  // packets, at least one frame came back that would otherwise have been
  // dropped incomplete. This is the assertion the whole item exists for, and
  // it is the one that would have caught a silently-degraded parity path.
  check(
    s2.framesRecoveredByParity > 0,
    `framesRecoveredByParity = ${s2.framesRecoveredByParity}, want > 0 under ${PARITY_LOSS_PERCENT}% injected loss`,
  );

  if (problems.length > 0) {
    fail(`parity assertions failed:\n  - ${problems.join('\n  - ')}`);
  }
  log(
    `parity: ${s2.parityChunksReceived} symbols received, ${s2.framesRecoveredByParity} frames recovered, ` +
      `${s2.parityRecoveryFailures ?? 0} beyond repair, ${s2.framesSkippedWithinAllowance ?? 0} skipped within allowance`,
  );
}

// R30 (docs/35 §12 deviation 1, revised): the striped viewer pass, against
// the large-frame fixture whose deltas all exceed the burst threshold. This
// is the browser half the Go burst test cannot cover: the capability arriving
// on a real 0x0F stream, the controller sizing from the shipped reassembler's
// accounting, setStripe crossing two worker hops, real leg dials against the
// real relay, the 0x10 suppression, and the legs' shares merging back through
// the production pipeline. Flow-shaped and counter-based like every assertion
// here — the burst-buffer PHYSICS stay the Go test's job (frames here ride a
// zero-loss loopback), and the real Firefox buffer stays ST1's (docs/35 §13).
function assertStripeFlow(d1, d2) {
  const problems = [];
  const check = (ok, msg) => {
    if (!ok) problems.push(msg);
  };
  const s1 = latest(d1);
  const s2 = latest(d2);

  check(s2.stripeCapable === true, `stripeCapable = ${s2.stripeCapable}, want true (0x0F bit not seen)`);
  check(s2.stripeMode === 'on', `stripeMode = ${s2.stripeMode}, want the seeded 'on'`);
  // The large fixture's deltas are median 15 chunks + 2 parity → the
  // controller must size to at least 2 legs (3 expected; ≥2 asserted so a
  // re-encoded fixture at the margin degrades this to a looser pass rather
  // than a flake).
  check(s2.stripeNeeded >= 2, `stripeNeeded = ${s2.stripeNeeded}, want >= 2 on the large fixture`);
  check(s2.stripeActive >= 2, `stripeActive = ${s2.stripeActive}, want >= 2 (legs engaged)`);
  check((s2.stripeLegDeaths ?? 0) === 0, `stripeLegDeaths = ${s2.stripeLegDeaths}, want 0 on a loopback`);
  // Frames must keep completing THROUGH the stripe — arriving on legs,
  // merging in the reassembler — not merely before it engaged.
  check(
    s2.framesCompleted - s1.framesCompleted > 0,
    `no frames completed between the captures (${s1.framesCompleted} → ${s2.framesCompleted}) while striped`,
  );
  // Loss-shaped counters on a clean loopback: engagement itself must not
  // manufacture holes. A bounded few incompletes are runner weather (the
  // UDP-buffer caps); a stream of them is the split dropping shares.
  const incompletes = (s2.framesDroppedIncomplete ?? 0) - (s1.framesDroppedIncomplete ?? 0);
  check(
    incompletes <= 3,
    `framesDroppedIncomplete rose by ${incompletes} between captures — striping is losing shares`,
  );

  if (problems.length > 0) {
    fail(`stripe assertions failed:\n  - ${problems.join('\n  - ')}`);
  }
  log(
    `stripe: ${s2.stripeActive} legs active (needed ${s2.stripeNeeded}), ` +
      `${s2.stripeLegDials} dials, ${s2.stripeLegDeaths ?? 0} deaths, ` +
      `${s2.framesCompleted - s1.framesCompleted} frames completed striped, ` +
      `${s2.duplicateChunks ?? 0} dup chunks (transition overlap)`,
  );
}

// R87 (docs/91 SG2): a Most stable viewer with Striping seeded On, on the
// clean loopback. On engages ×2 at join without evidence (D10), so this is
// deterministic where Auto would correctly stay at ×1 here. What only a real
// browser against a real relay shows: CAP_STRIPED_DVR arriving, the DVR leg
// dial (leg=1, stripe=2, the primary's delivery/buffer/owner) being accepted,
// GOPs arriving on BOTH connections, and the reorder buffer playing the
// interleave back — assertFlow's fps floors and assertDvrFlow's 1:1
// keyframe/carrier invariant (both counted across connections) still hold.
function assertDvrStripeFlow(d1, d2) {
  const problems = [];
  const check = (ok, msg) => {
    if (!ok) problems.push(msg);
  };
  const s1 = latest(d1);
  const s2 = latest(d2);

  check(s2.stripeDvrCapable === true, `stripeDvrCapable = ${s2.stripeDvrCapable}, want true (CAP_STRIPED_DVR not seen)`);
  check(s2.stripeMode === 'on', `stripeMode = ${s2.stripeMode}, want the seeded 'on'`);
  check(s2.dvrStripeWidth >= 2, `dvrStripeWidth = ${s2.dvrStripeWidth}, want >= 2 (DVR legs engaged)`);
  check((s2.stripeLegDials ?? 0) >= 1, `stripeLegDials = ${s2.stripeLegDials}, want >= 1`);
  check((s2.stripeLegDeaths ?? 0) === 0, `stripeLegDeaths = ${s2.stripeLegDeaths}, want 0 on a loopback`);
  // Every connection carries GOPs, not just the primary: the hash spreads
  // ~10 GOPs per capture gap over two connections.
  const b1 = s1.connectionBytesReceived ?? [];
  const b2 = s2.connectionBytesReceived ?? [];
  check(b2.length >= 2, `connectionBytesReceived = ${JSON.stringify(b2)}, want one entry per connection`);
  for (let i = 0; i < b2.length; i++) {
    check(
      b2[i] - (b1[i] ?? 0) > 0,
      `connection ${i} received no video between the captures (${b1[i] ?? 0} → ${b2[i]})`,
    );
  }

  if (problems.length > 0) {
    fail(`striped deep-buffer assertions failed:\n  - ${problems.join('\n  - ')}`);
  }
  log(
    `striped deep buffer: ×${s2.dvrStripeWidth}, bytes per connection ${JSON.stringify(b2)}, ` +
      `${s2.dvrDuplicateFrames ?? 0} duplicate / ${s2.dvrLateFramesDropped ?? 0} late frames, ` +
      `${s2.reorderGapResyncs ?? 0} gap resyncs`,
  );
}

// A context with the persisted transport settings seeded (the keys
// useTransportStore owns), the clipboard stubbed (the ViewerScreen.test.tsx
// precedent), and the publish-secret prompt disabled (loopback hosts count as
// dev environments, where the prompt defaults on) — all before any app code
// runs. `resilient` seeds R19's persisted toggle, which is the only way in:
// the mode is negotiated at connect, so it has to be set before the app runs.
async function newAppContext(browser, { relayUrl, certHash, delivery = null, telemetryUrl = null, parity = null, stripe = null, dvrBufferMs = null }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await context.addInitScript(
    ({ serverUrl, hash, deliveryMode, tmUrl, parityLevel, stripeMode, bufferMs }) => {
      // R37 (docs/40): the test relay is configured the way a real
      // deployment's is — config.relayUrl — so the app resolves it as the
      // pinned DEFAULT server rather than a migrated custom entry. (The
      // interim D15 suppression guard this originally worked around was
      // reverted — review R3-A — but this seeding stays right on its own:
      // it models a real deployment's config shape.) The legacy keys stay
      // seeded on purpose: every run also exercises the R37 migration
      // folding them into the default's credentials record (cert hash
      // included).
      localStorage.setItem('gawk.serverUrl', serverUrl);
      if (hash) localStorage.setItem('gawk.certHashHex', hash);
      // R19/R21: the persisted delivery choice is the only way in — the mode
      // is negotiated at connect, so it has to be set before the app runs.
      if (deliveryMode) localStorage.setItem('gawk:viewer-delivery', deliveryMode);
      // R29 (docs/34 §5.2): the persisted opt-DOWN, seeded the same way and
      // for the same reason — parity is negotiated at connect. Absent means
      // the fleet default, which is what the protected pass wants.
      if (parityLevel != null) localStorage.setItem('gawk:parity-level', String(parityLevel));
      // R30 (docs/35 §5.5): 'on' skips the loss detector (a zero-loss
      // loopback would never fire it) and engages from frame size alone,
      // which is what makes the striped pass deterministic. Seeded rather
      // than clicked for the same reason as delivery: it must be live
      // before the first sizing window fills.
      if (stripeMode) localStorage.setItem('gawk:stripe-mode', stripeMode);
      // The shipped public/config.js assigns nothing, so this seed survives.
      // R23: pin the terms version and pre-accept it so the broadcaster's
      // one-time acknowledgment modal never gates "Start a stream" — the same
      // move as requirePublishSecret:false above (skip a pre-start modal the
      // gate has its own unit coverage for). Pinning the version keeps this
      // robust when the bundled version bumps. Viewers are never gated.
      window.__GAWK_CONFIG__ = { requirePublishSecret: false, termsVersion: 'e2e', relayUrl: serverUrl };
      // R28: the split-origin override (docs/33 D1). Only set for the
      // telemetry pass — every other pass leaves it unset, which is what makes
      // the zero-request assertion below a real check rather than a tautology.
      if (tmUrl) window.__GAWK_CONFIG__.telemetryUrl = tmUrl;
      // The deep-buffer pass's non-default buffer (DEEP_BUFFER_CONFIG_MS).
      if (bufferMs != null) window.__GAWK_CONFIG__.dvrBufferMs = bufferMs;
      localStorage.setItem('gawk:terms-accepted', 'e2e');
      window.__gawkClipboard = [];
      Object.defineProperty(Navigator.prototype, 'clipboard', {
        configurable: true,
        get: () => ({
          writeText: (text) => {
            window.__gawkClipboard.push(text);
            return Promise.resolve();
          },
        }),
      });
    },
    { serverUrl: relayUrl, hash: certHash, deliveryMode: delivery, tmUrl: telemetryUrl, parityLevel: parity, stripeMode: stripe, bufferMs: dvrBufferMs },
  );
  return context;
}

function wirePageLogs(page, name) {
  const consoleLog = join(OUT, `${name}.log`);
  writeFileSync(consoleLog, '');
  page.on('console', (msg) => appendFileSync(consoleLog, `[${msg.type()}] ${msg.text()}\n`));
  page.on('pageerror', (err) => appendFileSync(consoleLog, `[pageerror] ${err}\n`));
}

// R19 (docs/24) resilient mode, from the client side. The relay half of the
// carrier path is covered in Go under injected packet loss
// (gawk-server/internal/transport/resilient_loss_test.go); what only a real
// browser can show is the other half — that the production viewer negotiates
// `?delivery=reliable` against a real relay and that its own carrier reader
// turns those uni streams back into decodable frames. Loss is deliberately
// NOT injected here: this pass exists to prove the client path exists and
// works, and the Go test owns the behaviour-under-loss claim.
//
// R21 (docs/26) Deep buffer, from the client side. assertFlow already covers
// the freeze this exists to catch — decoded/rendered fps floors — so this adds
// only what is specific to the mode: that it was actually granted, and the
// one-keyframe-per-carrier invariant.
//
// That invariant is field finding 1 (docs/26, 2026-07-23) turned into a test.
// A DVR subscriber's keyframes come from the ring at its own cursor; anything
// else sending it the *live* keyframe hands it a second, contradictory
// timeline and video freezes while every arrival counter keeps climbing. The
// tell was the ratio: keyframes arriving at ~2x the carrier-rotation rate.
// assertFlow would have failed on the frozen decoder, but the ratio names the
// cause instead of just the symptom.
function assertDvrFlow(d1, d2, expectBufferMs) {
  const problems = [];
  const check = (ok, msg) => {
    if (!ok) problems.push(msg);
  };
  const s1 = latest(d1);
  const s2 = latest(d2);

  // Only the relay's own DeliveryAck can say this: a replayed GOP is
  // byte-identical to a live one, so nothing observable distinguishes them.
  // 'reliable' here means the ?buffer= negotiation did not take.
  check(
    s2.deliveryMode === 'dvr',
    `deliveryMode = ${s2.deliveryMode}, want "dvr" (the ?buffer= negotiation did not take)`,
  );
  check(s2.dvrBufferMs > 0, `dvrBufferMs = ${s2.dvrBufferMs}, want > 0 (the ack carried no buffer)`);
  // The grant echoes what the viewer asked for (the relay's window is wider).
  // 3000 here means the viewer worker asked with the default, not the
  // deployment's config.dvrBufferMs.
  check(
    s2.dvrBufferMs === expectBufferMs,
    `dvrBufferMs = ${s2.dvrBufferMs}, want ${expectBufferMs} (config.dvrBufferMs did not reach the relay)`,
  );

  const growth = (key) => s2[key] - s1[key];
  const carriers = growth('carrierStreams');
  const keyframes = growth('keyframeStreamsReceived');
  check(carriers >= 1, `no carrier rotation between the captures (${s1.carrierStreams} → ${s2.carrierStreams})`);
  check(growth('carrierRecords') > 0, `no carrier records between the captures`);
  // One keyframe per rotation, both from the same cursor. A tolerance of 1
  // absorbs a capture landing between a rotation and its keyframe; 2x is the
  // signature of two timelines and must never pass.
  check(
    Math.abs(keyframes - carriers) <= 1,
    `${keyframes} keyframes vs ${carriers} carrier rotations between the captures — ` +
      `these must be 1:1 in DVR mode; a ratio near 2 means the viewer is being served ` +
      `two timelines (docs/26 field finding 1)`,
  );

  if (problems.length > 0) {
    fail(`deep-buffer assertions failed:\n  - ${problems.join('\n  - ')}`);
  }
  log(
    `deep buffer ok: ${keyframes} keyframes / ${carriers} carrier rotations (1:1), ` +
      `buffer ${s2.dvrBufferMs} ms`,
  );
}

// R25 (docs/28 NA7): the native broadcaster's audio lane, from the viewer's
// end. gawk-pubsim -audio drives the *real* engine send path — seq stamping,
// the 1 Hz config cadence, the wire encoding — so this covers what no Go test
// can: that a browser configures its decoder from our AudioConfig and decodes
// what follows.
//
// The kill criterion NA7 pre-registered is implemented here rather than
// argued about later: if headless Chrome cannot drive an AudioWorklet, the
// sink rows go unasserted and the harness SAYS SO (docs/25's no-silent-caps
// rule). The decode counters are worker-side and need no audio device, so they
// are asserted unconditionally — degrade the assertion, never drop the pass.
function assertAudioFlow(d1, d2) {
  const problems = [];
  const check = (ok, msg) => {
    if (!ok) problems.push(msg);
  };
  const s1 = latest(d1);
  const s2 = latest(d2);

  check(s2.audioState === 'active', `audioState = ${s2.audioState}, want "active"`);
  // The config the native lane advertises, as the viewer parsed it. A wrong
  // channel count here is docs/28 Decision 10's failure mode arriving three
  // layers from its cause — the difference being that the sender now refuses
  // to produce it, so seeing it would mean the check itself regressed.
  check(s2.audioCodec === 'opus', `audioCodec = ${s2.audioCodec}, want "opus"`);
  check(s2.audioSampleRate === 48000, `audioSampleRate = ${s2.audioSampleRate}, want 48000`);
  check(s2.audioChannels === 2, `audioChannels = ${s2.audioChannels}, want 2`);

  const received = s2.audioPacketsReceived - s1.audioPacketsReceived;
  const decoded = s2.audioPacketsDecoded - s1.audioPacketsDecoded;
  check(received > 0, `no audio packets arrived between the captures (${s1.audioPacketsReceived} → ${s2.audioPacketsReceived})`);
  check(decoded > 0, `no audio packets decoded between the captures (${s1.audioPacketsDecoded} → ${s2.audioPacketsDecoded})`);
  // Flow-shaped, like every other assertion here: a ratio, not a rate. A
  // contended 2-core runner may decode a few late, but a decoder that has
  // fallen away from arrivals is the failure this pass exists to catch.
  check(
    decoded >= received * 0.8,
    `decoded ${decoded} of ${received} arriving audio packets — the decoder is not keeping up`,
  );

  const sink = s2.audioBuffer;
  if (!sink) {
    log(
      'audio sink rows UNASSERTED: this browser exposed no AudioWorklet sink (no audio device). ' +
        'The decode counters above are asserted; overflowDrops/gapsSkipped are not (NA7 kill criterion).',
    );
  } else {
    const overflow = sink.overflowDrops - (s1.audioBuffer?.overflowDrops ?? 0);
    const skipped = sink.gapsSkipped - (s1.audioBuffer?.gapsSkipped ?? 0);
    // docs/20 finding 8's latch: overflow drops climbing *with* concealments
    // is the signature, and on a loopback link with a metronomic 20 ms
    // producer neither should move at all.
    check(overflow <= received * 0.05, `${overflow} audio overflow drops in ${received} packets (docs/20 finding 8's latch)`);
    check(skipped <= received * 0.05, `${skipped} audio gaps skipped in ${received} packets`);
  }

  if (problems.length > 0) {
    fail(`audio assertions failed:\n  - ${problems.join('\n  - ')}`);
  }
  log(
    `audio ok: ${received} packets arrived, ${decoded} decoded, ` +
      `${s2.audioCodec} ${s2.audioSampleRate} Hz ${s2.audioChannels} ch` +
      (sink ? `, sink buffered ${sink.bufferedMs} ms` : ', sink rows unasserted'),
  );
}

// Flow-shaped like every other assertion here (Decision 6) — counters that
// must move, never a rate or a stream count that a contended runner could
// legitimately miss.
function assertCarrierFlow(d1, d2) {
  const problems = [];
  const check = (ok, msg) => {
    if (!ok) problems.push(msg);
  };
  const s1 = latest(d1);
  const s2 = latest(d2);

  // 'reliable-requested' is the graceful degradation the viewer reports when
  // it asked for carriers and the relay served datagrams anyway — here that
  // means the negotiation broke, since both ends are this build.
  check(
    s2.deliveryMode === 'reliable',
    `deliveryMode = ${s2.deliveryMode}, want "reliable" (the ?delivery=reliable negotiation did not take)`,
  );
  check(s2.carrierStreams > 0, `carrierStreams = ${s2.carrierStreams}, want > 0`);
  // Between the captures (~5 s, GOP 500 ms) the relay must have rotated the
  // carrier and kept feeding it: a single stream that stopped delivering
  // would satisfy the counters above and nothing else.
  check(
    s2.carrierStreams - s1.carrierStreams >= 1,
    `no carrier rotation between the captures (${s1.carrierStreams} → ${s2.carrierStreams} streams)`,
  );
  check(
    s2.carrierRecords - s1.carrierRecords > 0,
    `no carrier records between the captures (${s1.carrierRecords} → ${s2.carrierRecords})`,
  );

  if (problems.length > 0) {
    fail(`resilient-mode assertions failed:\n  - ${problems.join('\n  - ')}`);
  }
  // Aborted carriers are recorded, not asserted: a reset GOP tail is the
  // relay shedding a slow subscriber, which a contended runner can legitimately
  // provoke — it is not a wire bug.
  log(
    `resilient mode ok: ${s2.carrierStreams} carrier streams, ${s2.carrierRecords} records ` +
      `(+${s2.carrierRecords - s1.carrierRecords} between captures, ${s2.carrierStreamsAborted ?? 0} aborted)`,
  );
}

async function browserScenario({
  relayUrl, certHash, id, attempt, expectedCodec, delivery = null, telemetryUrl = null,
  dwellMs = 0, duringDwell = null, expectAudio = false, parity = null, expectParity = null,
  stripe = null, expectStripe = false, expectDvrStripe = false, dvrBufferMs = null,
}) {
  const browser = await launchBrowser();
  try {
    const context = await newAppContext(browser, { relayUrl, certHash, delivery, telemetryUrl, parity, stripe, dvrBufferMs });
    const page = await context.newPage();
    wirePageLogs(page, `console-${attempt}`);

    // R28 (docs/33 D12): "default off" is a RUNTIME claim, not only a
    // chart-render one. Without a fleet telemetry key the relay sends no
    // hello, so a viewer must issue literally zero telemetry requests — and
    // every pass except the telemetry one runs exactly that way. Recording it
    // here makes the guarantee a standing assertion on every PR instead of a
    // property nobody re-checks.
    const telemetryRequests = [];
    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('/api/telemetry/') || url.includes('/v1/ingest') ||
          url.includes(`:${TM_INGEST_PORT}`)) {
        telemetryRequests.push(`${req.method()} ${url}`);
      }
    });

    await page.goto(`${APP_URL}/#/view/${id}`);

    // Open the stats overlay (Ctrl+Alt+Shift+D). Press-and-check: the hotkey
    // toggles, so never press while it is already visible.
    const overlay = page.locator('[role="dialog"][aria-label="Stream stats"]');
    await pollFor(
      async () => {
        if (await overlay.isVisible()) return true;
        await page.keyboard.press('Control+Alt+Shift+D');
        await sleep(300);
        return overlay.isVisible();
      },
      15_000,
      500,
      'the stats overlay',
    );

    // Frames flowing: the Delivery section's Completed counter goes numeric
    // and positive once the primed keyframe + deltas decode.
    await pollFor(
      async () => {
        const v = (await rowValue(page, 'Completed'))?.trim();
        return /^\d+$/.test(v) && Number(v) > 0;
      },
      30_000,
      1000,
      'the first completed frame',
    );
    log('viewer is receiving frames; sampling diagnostics');

    // Deep buffer holds ~3 s before it presents anything, so "frames are
    // arriving" happens a playout offset before "frames are decoding". Waiting
    // only for arrival would capture a median window still full of the
    // pre-decode zeros and fail assertFlow's fps floors on a healthy run — a
    // flake that would (correctly) get the pass deleted rather than fixed.
    // Wait for decode itself, then let the ≤6-sample window fill with it.
    if (delivery === 'deep') {
      await pollFor(
        async () => {
          const v = (await rowValue(page, 'Decoded'))?.trim();
          return /^\d+$/.test(v) && Number(v) > 0;
        },
        30_000,
        1000,
        'the first decoded frame (deep buffer holds a playout offset first)',
      );
      await sleep(DEEP_BUFFER_SETTLE_MS);
    }

    // The first completed frame proves flow, but the ≤6-sample median window
    // still holds the connect/prime ticks behind it, each a zero. Let ~4
    // healthy ticks land so those cannot be a majority — the same settle the
    // broadcaster scenario takes after its first encoded frame, and for the
    // same reason (a 4-sample window is where medianRecent stops being
    // robust).
    await sleep(2000);
    const diag1 = await captureDiagnostics(page, `diagnostics-${attempt}-1`);
    await sleep(SAMPLE_GAP_MS);
    const diag2 = await captureDiagnostics(page, `diagnostics-${attempt}-2`);
    assertFlow(diag1, diag2, expectedCodec);
    if (delivery === 'resilient') assertCarrierFlow(diag1, diag2);
    if (delivery === 'deep') assertDvrFlow(diag1, diag2, dvrBufferMs);
    if (expectAudio) assertAudioFlow(diag1, diag2);
    if (expectParity != null) assertParityFlow(diag1, diag2, { expectParity });
    if (expectStripe) assertStripeFlow(diag1, diag2);
    if (expectDvrStripe) assertDvrStripeFlow(diag1, diag2);

    const shot = await page.locator('canvas').first().screenshot();
    writeFileSync(join(OUT, `viewer-${attempt}.png`), shot);
    assertNonBlack(shot);

    // R28: hold the session open past the collector's flush interval, then
    // navigate away so the unmount path sends its final batch. Both halves
    // matter — the periodic flush is what a long session relies on, and the
    // final one is what lets the service finalize without waiting out an idle
    // timeout.
    if (dwellMs > 0) {
      await sleep(dwellMs);
      log(`telemetry dwell complete after ${dwellMs / 1000}s; ${telemetryRequests.length} ingest request(s) observed`);
      // Anything that needs the session to still EXIST has to run here. The
      // relay's subscriberDetails is the obvious one: once the page navigates
      // away the subscriber is gone and /statusz can no longer be joined
      // against — which is how the first version of this pass managed to
      // "prove" the relay had minted no telemetry identity at all.
      if (duringDwell) await duringDwell(page);
      await page.goto('about:blank');
      await sleep(1500);
    }

    // R28: the default-off runtime guarantee. On the telemetry pass this is
    // inverted — the point there is that requests DID happen.
    if (telemetryUrl === null && telemetryRequests.length > 0) {
      fail(
        `telemetry is off (no fleet key) but the viewer made ${telemetryRequests.length} ` +
          `telemetry request(s): ${telemetryRequests.slice(0, 3).join(', ')}`,
      );
    }
    if (telemetryUrl !== null && telemetryRequests.length === 0) {
      fail('telemetry is enabled but the viewer made no ingest request at all');
    }
    return { telemetryRequests };
  } finally {
    await browser.close();
  }
}

// ---------------------------------------------------------------------------
// R28 telemetry (docs/33): the whole pipe, for real
// ---------------------------------------------------------------------------
//
// Every other R28 test runs against fakes, in-memory sinks or handler-level
// calls. This is the only thing that proves the pipe EXISTS end to end: a real
// relay mints a real 0x0D hello onto a real uni stream, a real browser parses
// it and POSTs a real batch, and a real service verifies the token and stores
// a session that diagnose() can then answer about.
//
// It is the R19 finding-10 lesson applied before it costs anything: the
// carrier path shipped with every test against fakes, so a regression
// degrading it back to lossy delivery would have shipped green.

// Captured while the viewer is still attached: once it leaves, /statusz no
// longer lists it and there is nothing left to join against.
async function captureRelayView(opsUrl) {
  const st = await (await fetch(`${opsUrl}/statusz`)).json();
  const broadcast = Object.values(st.broadcasts ?? {}).find((b) => b.publisherActive);
  return {
    sessionIds: new Set(
      (broadcast?.subscriberDetails ?? []).map((d) => d.sessionId).filter(Boolean),
    ),
    publisherSessionId: broadcast?.publisherSessionId,
    subscriberKeys: (broadcast?.subscriberDetails ?? []).map((d) => d.key).filter(Boolean),
  };
}

async function assertTelemetryPipe({ readUrl, relayView, overlaySession, id }) {
  const problems = [];
  const check = (ok, msg) => {
    if (!ok) problems.push(msg);
  };

  const relaySessionIds = relayView.sessionIds;
  check(
    relaySessionIds.size > 0,
    'no subscriberDetails[].sessionId on /statusz — the relay minted no telemetry identity',
  );
  // D2: the display key and the join key stay INDEPENDENT handles. Deriving
  // one from the other would leak part of a bearer credential into a
  // public-ish JSON endpoint.
  for (const key of relayView.subscriberKeys) {
    check(!relaySessionIds.has(key), `subscriber key ${key} is also a sessionId; they must stay independent`);
  }
  // pubsim is a Go publisher with no telemetry client of its own, but the
  // RELAY still mints it an identity — which is what makes a broadcaster
  // session joinable the day a native reporter is pointed at the service.
  check(
    typeof relayView.publisherSessionId === 'string' && relayView.publisherSessionId.length === 24,
    `publisherSessionId = ${relayView.publisherSessionId}, want a 24-hex handle`,
  );

  // docs/33 §4.13: the operator-facing half of the same join. Everything below
  // proves the datasets CAN be joined; this proves a person on a call can
  // perform the join, because the id is on their screen and it is the relay's.
  // Read off the live overlay, so it covers the whole path a unit test fakes:
  // wire 0x0D on a real uni stream → the worker hop → the collector → the row.
  check(
    typeof overlaySession?.full === 'string' && relaySessionIds.has(overlaySession.full),
    `the viewer overlay shows session ${JSON.stringify(overlaySession?.full)}, ` +
      `which is not one the relay minted ([${[...relaySessionIds].join(', ')}])`,
  );
  // And the visible value is the dashboard's own prefix — the eight characters
  // someone reads down a phone line have to match the column they will be
  // looked up in.
  if (typeof overlaySession?.full === 'string') {
    check(
      overlaySession.short === `${overlaySession.full.slice(0, 8)}…`,
      `the overlay shows ${JSON.stringify(overlaySession.short)}, ` +
        `want the dashboard's prefix ${JSON.stringify(`${overlaySession.full.slice(0, 8)}…`)}`,
    );
  }

  // The service's view. Poll: the collector flushes on its own schedule and
  // finalize runs on the sweep. pollFor is a predicate (it returns nothing),
  // so the rows are captured on the way past.
  let sessions = [];
  await pollFor(
    async () => {
      const rsp = await fetch(`${readUrl}/v1/sessions?since=1h`);
      if (!rsp.ok) return false;
      const rows = await rsp.json();
      if (!Array.isArray(rows) || rows.length === 0) return false;
      sessions = rows;
      return true;
    },
    60_000,
    2000,
    'a finalized session in the telemetry store',
  );

  const viewers = sessions.filter((r) => r.role === 'viewer');
  check(viewers.length > 0, `no viewer sessions stored (got ${JSON.stringify(sessions)})`);

  // THE JOIN — the thing R28 exists for, and the one claim no unit test can
  // make: the relay's view of a viewer and the viewer's own report are the
  // same session (docs/33 D2). Before TM1 these were two datasets with no
  // shared key at all.
  const joined = viewers.filter((r) => relaySessionIds.has(r.sessionId));
  check(
    joined.length > 0,
    `no stored session's id appears in the relay's subscriberDetails — ` +
      `relay had [${[...relaySessionIds].join(', ')}], store had ` +
      `[${viewers.map((r) => r.sessionId).join(', ')}]`,
  );

  const target = joined[0] ?? viewers[0];
  if (target) {
    // Zero PII, asserted on what is actually STORED rather than on what the
    // client intended to send (docs/33 D8).
    check(
      /^[A-Za-z]+ \d+$/.test(target.browser ?? ''),
      `browser = ${JSON.stringify(target.browser)}, want a coarse class like "Chrome 152"`,
    );
    check(
      target.relayCoverage === 'full' || target.relayCoverage === 'partial',
      `relayCoverage = ${target.relayCoverage}; the relay was scraped, so it must not be "none"`,
    );

    // diagnose() answers about a real session, and answers cheaply.
    const rsp = await fetch(`${readUrl}/v1/sessions/${target.sessionId}/diagnose`);
    check(rsp.ok, `diagnose: HTTP ${rsp.status}`);
    if (rsp.ok) {
      const raw = await rsp.text();
      const rep = JSON.parse(raw);
      writeFileSync(join(OUT, 'telemetry-diagnose.json'), raw);
      check(
        typeof rep.healthy === 'boolean' && Array.isArray(rep.passed),
        `diagnose returned no verdict shape: ${raw.slice(0, 200)}`,
      );
      // A loopback fixture stream is healthy by construction. A verdict that
      // invents problems here is the "boring case must not invent problems"
      // criterion failing (docs/33 §6.1).
      check(
        rep.healthy === true,
        `diagnose called a clean loopback session unhealthy: ${JSON.stringify(rep.findings)}`,
      );
      check(rep.passed.length > 0, 'a healthy verdict named no passed checks — its basis is missing');
      // D10's ceiling, on a real response rather than a synthetic one.
      check(
        raw.length <= 32 * 1024,
        `diagnose response is ${raw.length} bytes, over the 32 KB ceiling`,
      );
      // And it must carry no series (D6/D10).
      for (const forbidden of ['samples', 'points', 'series']) {
        check(!(forbidden in rep), `diagnose returned "${forbidden}" — it must return verdicts, not series`);
      }
    }
  }

  // The live projection sees the broadcast while it is still running.
  const liveRsp = await fetch(`${readUrl}/live`);
  check(liveRsp.ok, `live: HTTP ${liveRsp.status}`);
  if (liveRsp.ok) {
    const snap = await liveRsp.json();
    writeFileSync(join(OUT, 'telemetry-live.json'), JSON.stringify(snap, null, 2));
    check(Array.isArray(snap.live), 'live snapshot has no live array');
    check(
      (snap.live ?? []).length > 0,
      'the live projection shows no broadcasts while one is streaming',
    );
    const b = (snap.live ?? [])[0];
    if (b) {
      // Never green on absence: every session row must carry an explicit
      // freshness state, and a broadcast with viewers must show them.
      for (const sv of b.sessions ?? []) {
        check(
          ['reporting', 'stale', 'unknown'].includes(sv.clientState),
          `session ${sv.sessionId} has clientState ${JSON.stringify(sv.clientState)}`,
        );
        check(
          ['ok', 'warn', 'bad', 'unknown'].includes(sv.severity),
          `session ${sv.sessionId} has severity ${JSON.stringify(sv.severity)}`,
        );
      }
    }
  }

  // The dashboard is served, self-contained, from the same listener.
  const dashRsp = await fetch(`${readUrl}/`);
  check(dashRsp.ok, `dashboard: HTTP ${dashRsp.status}`);
  if (dashRsp.ok) {
    const html = await dashRsp.text();
    check(html.includes('<title>gawk telemetry'), 'dashboard did not serve its page');
  }

  if (problems.length > 0) {
    fail(`telemetry pipe assertions failed:\n  - ${problems.join('\n  - ')}`);
  }
  log(
    `telemetry pipe ok: ${sessions.length} stored session(s), ` +
      `${joined.length} joined to the relay's own view by sessionId; ` +
      `the viewer's own overlay named ${overlaySession?.short} (${overlaySession?.full})`,
  );
  void id;
}

// ---------------------------------------------------------------------------
// Browser broadcaster (Z5, docs/25 Decision 9)
// ---------------------------------------------------------------------------

// Z5's flow-shaped funnel assertions over the broadcaster's own diagnostics
// (capture → encode → sent, docs/13 D5). Floors sit far below the 30 fps tab
// capture rate — flow, not performance, same as the viewer side.
function assertBroadcastFlow(d1, d2) {
  const problems = [];
  const check = (ok, msg) => {
    if (!ok) problems.push(msg);
  };

  // Chromium always carries a software H.264 encoder, so the negotiation
  // cascade must land on some avc1 variant; anything else means the config
  // path changed.
  check(
    typeof d2.encoder?.codec === 'string' && /^avc1\./.test(d2.encoder.codec),
    `encoder codec = ${d2.encoder?.codec}, want an avc1 variant`,
  );

  for (const [name, d] of [
    ['capture 1', d1],
    ['capture 2', d2],
  ]) {
    const capture = medianRecent(d, 'captureFps');
    const encoder = medianRecent(d, 'encoderFps');
    const sent = medianRecent(d, 'sentFps');
    check(capture >= 10, `${name}: median capture fps = ${capture}, want >= 10`);
    check(encoder >= 5, `${name}: median encoder fps = ${encoder}, want >= 5`);
    check(sent > 0, `${name}: median sent fps = ${sent}, want > 0`);
  }

  const s1 = latest(d1);
  const s2 = latest(d2);
  // Placement is recorded, not asserted: headless Chrome 149 exposes no
  // MediaStreamTrackProcessor in workers and refuses MediaStreamTrack
  // transfer, so the R11 capability probe correctly falls back to the
  // main-thread pipeline here — a legitimate production path (Firefox always
  // takes it), exercised end-to-end either way.
  check(
    s2.pipelineContext === 'worker' || s2.pipelineContext === 'main-thread',
    `pipelineContext = ${s2.pipelineContext}, want a reported pipeline placement`,
  );

  const growth = (key) => s2[key] - s1[key];
  const encoded = growth('encodedFrames');
  check(encoded > 0, 'no frames encoded between the captures');
  check(growth('keyframes') >= 1, 'no keyframe encoded between the captures (GOP is 500 ms)');
  // R84 (docs/88 OD2): this pass seeds no Delivery, so it runs the browser's
  // default, Reliable since 2026-11-11, against a relay with carriers on
  // under Chromium. Pinned, not read from the stats: a silent fallback to
  // datagrams must fail here, as this is the one CI check of the default.
  check(s2.uplinkModeRequested === 'reliable', `uplinkModeRequested = ${s2.uplinkModeRequested}, want the default "reliable" (docs/88 OD2)`);
  check(s2.uplinkMode === 'carrier', `uplinkMode = ${s2.uplinkMode}, want "carrier" (Chromium, relay advertises carriers)`);
  check(growth('uplinkCarriersOpened') > 0, 'no carrier streams opened between the captures (Reliable)');
  check(growth('keyframeStreamsSent') >= 1, 'no keyframe streams sent between the captures');
  check(growth('bytesSent') > 0, 'no bytes sent between the captures');
  // Loopback link: a keyframe stream that fails to open here is a real bug,
  // and encoder drops must not dominate the encode rate.
  check(growth('keyframeStreamsFailed') === 0, `${growth('keyframeStreamsFailed')} keyframe streams failed between captures`);
  check(
    growth('droppedFrames') <= encoded,
    `encoder dropped ${growth('droppedFrames')} vs encoded ${encoded} between captures — drops dominate`,
  );

  if (problems.length > 0) {
    fail(`broadcast flow assertions failed:\n  - ${problems.join('\n  - ')}`);
  }
  log(
    `broadcast flow ok: capture/encode/sent ≈ ${medianRecent(d2, 'captureFps')}/${medianRecent(d2, 'encoderFps')}/${medianRecent(d2, 'sentFps')} fps, ` +
      `codec ${d2.encoder.codec} (${d2.encoder.acceleration}), ${encoded} frames encoded between captures, ` +
      `pipeline ${s2.pipelineContext}, delivery ${s2.uplinkModeRequested} as ${s2.uplinkMode}`,
  );
}

// Drives the production broadcaster surface in its own headless browser: an
// animated tab is opened first, then the real "Start a stream" click's
// getDisplayMedia picker auto-selects it via the launch flag (the Z5 spike:
// headless *screen* capture grants but delivers black frames; *tab* capture
// delivers real pixels — don't switch back to a desktop-source flag). Returns
// the live browser (the broadcast must outlive this function) + the minted ID.
// Z5's front half: a browser on the production broadcaster surface, LIVE with
// a minted ID. Shared with the gated-rooms pass, which then keeps driving the
// same page — so this returns it rather than closing over it.
async function startBrowserBroadcast({ relayUrl, certHash, attempt, delivery = null }) {
  const browser = await launchBrowser([
    `--auto-select-tab-capture-source-by-title=${ANIM_TITLE}`,
  ]);
  try {
    const context = await newAppContext(browser, { relayUrl, certHash });
    // R84 (docs/88 D6): the Delivery setting, as the Settings control stores
    // it. Unset leaves the default (Reliable since 2026-11-11, docs/88 OD2).
    if (delivery) {
      await context.addInitScript((d) => localStorage.setItem('gawk.uplinkDelivery', d), delivery);
    }

    // The capture source. Tab capture keeps a captured background tab
    // painting (spike-verified: full 30 fps with the tab unfocused).
    const animPage = await context.newPage();
    await animPage.setContent(ANIM_HTML);

    const page = await context.newPage();
    wirePageLogs(page, `console-broadcaster-${attempt}`);
    await page.goto(`${APP_URL}/#/broadcast`);
    await page.getByRole('button', { name: 'Start a stream' }).click();

    // LIVE = the topbar shows the minted broadcast code. Covers connect +
    // auto-granted capture + encoder init.
    const code = page.locator('code').first();
    await pollFor(
      async () => /^[A-Z0-9]{6}$/.test(((await code.textContent().catch(() => '')) ?? '').trim()),
      30_000,
      500,
      'the LIVE stage with a broadcast code',
    );
    const id = (await code.textContent()).trim();
    log(`browser broadcaster is LIVE as ${id}`);
    return { browser, page, id };
  } catch (err) {
    await browser.close();
    throw err;
  }
}

// R84 BR4 (docs/88 §8): the browser broadcaster's uplink loses whole bursts —
// every packet for UPLINK_OUTAGE.forMs of each everyMs, a radio going away —
// on a link between it and the relay, and a Smoother viewer (reliable
// delivery, no loss allowance) watches. On Lowest latency the chunks lost in
// an outage are gone before the relay (BUGS.md's cause: frames reach it with
// holes) and the viewer freezes to the next keyframe; on Reliable the GOP
// rides one stream behind its keyframe and QUIC retransmits, so no frame
// reaches the relay with a hole. What remains on Reliable is docs/75 D2's
// trade: when an outage straddles a rotation, the next GOP's keyframe can land
// before the old GOP's retransmitted tail, which the relay then drops as stale
// and the viewer skips (a jump to that keyframe, not a wait for one) — the
// share of docs/88 table S5's 98–99 % that is not 100. So Reliable must show
// fewer gap resyncs than Lowest latency under the same outages, and any it
// shows must come with the relay dropping a stale GOP tail. (The relay's
// ingress-loss window finalizes a frame only 1024 frames later, ~34 s, so it
// cannot judge a 12 s pass; its stale-record counter is immediate.)
// Flow-shaped (docs/25 Decision 6): counters that move or stay put, never a
// rate.
const UPLINK_OUTAGE = { everyMs: 1500, forMs: 150 };
const UPLINK_OUTAGE_WATCH_MS = 12_000;

// This pass's broadcast on /statusz: the one key that was not there before it
// started (the relay keys broadcasts by an HMAC of their ID).
async function statuszBroadcasts(opsUrl) {
  return (await (await fetch(`${opsUrl}/statusz`)).json()).broadcasts ?? {};
}

async function uplinkOutagePass({ certHash, opsUrl, delivery }) {
  const before = new Set(Object.keys(await statuszBroadcasts(opsUrl)));
  const link = await startLossyLink(RELAY_PORT, 0, { uplink: true });
  const lossyUrl = `https://127.0.0.1:${link.port}`;
  const { browser: pubBrowser, page: pubPage, id } = await startBrowserBroadcast({
    relayUrl: lossyUrl, certHash, attempt: `uplink-${delivery}`, delivery,
  });
  let viewerBrowser = null;
  try {
    await pubPage.getByRole('button', { name: 'Show stats' }).click();
    await pollFor(
      async () => {
        const v = (await rowValue(pubPage, 'Encoded'))?.trim();
        return /^\d+$/.test(v) && Number(v) >= WARMUP_FRAMES;
      },
      30_000,
      500,
      `${WARMUP_FRAMES} encoded frames (uplink-${delivery})`,
    );

    viewerBrowser = await launchBrowser();
    const context = await newAppContext(viewerBrowser, { relayUrl: `https://127.0.0.1:${RELAY_PORT}`, certHash, delivery: 'resilient' });
    const page = await context.newPage();
    wirePageLogs(page, `console-uplink-${delivery}-viewer`);
    await page.goto(`${APP_URL}/#/view/${id}`);
    const overlay = page.locator('[role="dialog"][aria-label="Stream stats"]');
    await pollFor(
      async () => {
        if (await overlay.isVisible()) return true;
        await page.keyboard.press('Control+Alt+Shift+D');
        await sleep(300);
        return overlay.isVisible();
      },
      15_000,
      500,
      'the stats overlay',
    );
    await pollFor(
      async () => {
        const v = (await rowValue(page, 'Completed'))?.trim();
        return /^\d+$/.test(v) && Number(v) > 0;
      },
      30_000,
      1000,
      'the first completed frame',
    );
    await sleep(2000);

    // Armed once both ends run, so the handshakes and the priming keyframe
    // are not what gets lost.
    const all = await statuszBroadcasts(opsUrl);
    const key = Object.keys(all).find((k) => !before.has(k) && all[k].publisherActive);
    if (!key) fail(`uplink-${delivery}: its broadcast is not on /statusz`);
    const ingress = async () => (await statuszBroadcasts(opsUrl))[key] ?? {};

    link.setOutage(UPLINK_OUTAGE);
    const r1 = await ingress();
    const v1 = latest(await captureDiagnostics(page, `diagnostics-uplink-${delivery}-1`));
    await sleep(UPLINK_OUTAGE_WATCH_MS);
    const v2 = latest(await captureDiagnostics(page, `diagnostics-uplink-${delivery}-2`));
    const r2 = await ingress();
    const pub = latest(await captureDiagnostics(pubPage, `broadcast-diagnostics-uplink-${delivery}`));
    link.setOutage(null);

    const d = (o1, o2, k) => (o2[k] ?? 0) - (o1[k] ?? 0);
    const result = {
      pub,
      resyncs: d(v1, v2, 'reorderGapResyncs'),
      completed: d(v1, v2, 'framesCompleted'),
      stale: d(r1, r2, 'uplinkRecordsStale'),
    };
    log(
      `uplink outages (${UPLINK_OUTAGE.forMs} ms every ${UPLINK_OUTAGE.everyMs} ms), ${delivery}: ` +
        `broadcaster ${pub.uplinkMode} (${pub.uplinkCarriersOpened} carriers, ${pub.uplinkRecordsShed} records shed); ` +
        `relay ${result.stale} stale records dropped; ` +
        `Smoother viewer ${result.completed} frames completed, ${result.resyncs} gap resyncs`,
    );
    return result;
  } finally {
    link.setOutage(null);
    await viewerBrowser?.close();
    await pubBrowser.close();
    // The broadcast must read inactive before assertRelaySide, which counts
    // the active publishers and holds each to zero ingress loss.
    await pollFor(
      async () => {
        const st = await (await fetch(`${opsUrl}/statusz`)).json();
        return Object.values(st.broadcasts ?? {}).filter((b) => b.publisherActive).length === 1;
      },
      40_000,
      250,
      `the uplink-${delivery} broadcaster to leave`,
    );
    link.close();
  }
}

// R67 (docs/69 HO2, D9): the desktop handoff in a browser with NO gawk://
// handler registered — the case of everyone without the app. Clicking the
// offer and opening a `?desktop=1` link must both leave the SPA in place with
// its pending room, behind the Opening modal; Continue in the browser must
// hand back a working Start. Whether a browser WITH the app launches it is
// the owner's per-browser pass (HO4), not something headless can show.
async function desktopHandoffCheck({ relayUrl, certHash }) {
  const assertStillHere = async (p, what) => {
    if (!new URL(p.url()).hash.startsWith('#/broadcast')) {
      fail(`desktop handoff (${what}): the page navigated away to ${p.url()}`);
    }
    if (!(await p.getByTestId('pending-room').textContent()).includes('vip-e2e-handoff')) {
      fail(`desktop handoff (${what}): the pending room chip is gone`);
    }
  };
  let browser = await launchBrowser();
  try {
    const context = await newAppContext(browser, { relayUrl, certHash });
    const page = await context.newPage();
    wirePageLogs(page, 'console-desktop-handoff');
    const dialog = page.getByRole('dialog', { name: 'Opening the desktop app' });

    // The offer's click: the anchor's own navigation to an unhandled scheme.
    await page.goto(`${APP_URL}/#/broadcast?room=vip-e2e-handoff`);
    const offer = page.getByRole('link', { name: 'Open in the desktop app' });
    const href = await offer.getAttribute('href');
    if (href !== 'gawk://broadcast?room=vip-e2e-handoff') fail(`desktop handoff: the offer links to ${href}`);
    await offer.click();
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    await sleep(1000);
    await assertStillHere(page, 'offer click');
    // Once a launch is attempted, headless Chrome stops delivering trusted
    // input to the tab — its external-protocol prompt is up and nothing can
    // answer it (verified 2026-10-06: a real click lands only when the
    // launch was suppressed). A person answers the prompt first; here the
    // button is clicked through the DOM.
    await page.getByRole('button', { name: 'Continue in the browser' }).evaluate((el) => el.click());
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    if (!(await page.getByRole('button', { name: 'Start a stream' }).isEnabled())) {
      fail('desktop handoff: Start is not enabled after Continue in the browser');
    }

    // D9: the link asks for the app; the hidden iframe launches on load.
    // A fresh tab, as a link opens one: on the page above, a hash-only
    // navigation would keep the screen mounted, and the screen reads the
    // link once, on mount. In a fresh browser, too: the offer click's launch
    // left an external-protocol prompt up that nothing answers, and with it
    // in the same browser this tab's dialog — rendered, launch logged —
    // intermittently never passed the visibility wait (PR #467's CI).
    await browser.close();
    browser = await launchBrowser();
    const linkContext = await newAppContext(browser, { relayUrl, certHash });
    const linkPage = await linkContext.newPage();
    wirePageLogs(linkPage, 'console-desktop-handoff-link');
    await linkPage.goto(`${APP_URL}/#/broadcast?room=vip-e2e-handoff&desktop=1`);
    // The dialog is the mount's first render, so this wait starts at the
    // load event and covers the whole cold boot of a fresh browser — the
    // offer's 5 s above starts after a click whose own auto-wait already
    // absorbed it. Boot-sized like every other first wait in this file:
    // under a 25% CPU quota the dialog shows at 7-8 s, and 5 s failed CI
    // runs that the next attempt passed.
    await linkPage.getByRole('dialog', { name: 'Opening the desktop app' }).waitFor({ state: 'visible', timeout: 15_000 });
    await sleep(1000);
    await assertStillHere(linkPage, '?desktop=1');
    if (linkPage.url().includes('desktop=')) fail('desktop handoff: ?desktop= was not stripped from the URL');
    log('desktop handoff: the page stays put with no gawk:// handler (offer click and ?desktop=1)');
  } finally {
    await browser.close();
  }
}

async function broadcasterScenario({ relayUrl, certHash, attempt }) {
  const { browser, page, id } = await startBrowserBroadcast({ relayUrl, certHash, attempt });
  try {
    await page.getByRole('button', { name: 'Show stats' }).click();
    await page
      .locator('[role="dialog"][aria-label="Stream stats"]')
      .waitFor({ state: 'visible', timeout: 5000 });

    // Wait for the funnel to warm up, never a fixed guess at how long that
    // takes — and gate on *progress*, not on a rate, so the wait stays
    // independent of the rates assertBroadcastFlow() then checks.
    //
    // A wall-clock sleep is knife-edge here: the stats cadence is 500 ms, so
    // 2 s buys 4 samples, and medianRecent() over a 4-sample window flips on
    // a single tick. The two ends warm up very differently — a dev macOS box
    // reaches 60 fps in ~1.5 s (before that, zeros), while a 2-core CI runner
    // software-encoding 720p30 ramps through 2–16 fps for ~3.5 s before it
    // settles. Neither a fixed sleep nor "the first encoded frame" (true at
    // 2 fps, on the runner's very first tick) survives both.
    //
    // The encoded-frame counter does: it is monotonic, and reaching it takes
    // proportionally longer on a slower pipeline, which is exactly the
    // scaling wanted. 30 frames lands at t≈3.5 s on the CI runner (past the
    // ramp) and ~0.5 s on a fast local box. Bounded like every other wait.
    await pollFor(
      async () => {
        const v = (await rowValue(page, 'Encoded'))?.trim();
        return /^\d+$/.test(v) && Number(v) >= WARMUP_FRAMES;
      },
      30_000,
      500,
      `${WARMUP_FRAMES} encoded frames (encoder warm-up)`,
    );
    // Then let ~4 post-warm-up ticks land, so any residual ramp sample is a
    // minority of the ≤6-sample median window.
    await sleep(2000);
    const diag1 = await captureDiagnostics(page, `broadcast-diagnostics-${attempt}-1`);
    await sleep(SAMPLE_GAP_MS);
    const diag2 = await captureDiagnostics(page, `broadcast-diagnostics-${attempt}-2`);
    assertBroadcastFlow(diag1, diag2);
    // R40 control (docs/71 D13): this relay runs without -screening-notice,
    // so the server picker's probe of it carries no screening bit and its row
    // shows no mark.
    const picker = await openServerPicker(page.context());
    try {
      if (picker.marks !== 0) {
        fail('the server picker marks content screening on a relay without -screening-notice');
      }
    } finally {
      await picker.page.close();
    }

    return { browser, id };
  } catch (err) {
    await browser.close();
    throw err;
  }
}

// R40 (docs/71 D13): the server picker, opened from the landing page's chip
// in a new page of `context`, once the deployment's own row has its probe
// result: how many content-screening marks that row shows, and the first
// one's text and tooltip. The row's latency ends the wait either way, since
// the mark comes from the same probe.
async function openServerPicker(context) {
  const page = await context.newPage();
  await page.goto(`${APP_URL}/#/`);
  await page.getByRole('button', { name: 'Choose server' }).click();
  const row = page.getByRole('option', { name: /This deployment/ });
  await row.getByText(/\d+ ms/).waitFor({ state: 'visible', timeout: 15_000 });
  const mark = row.getByTestId('server-screening');
  const marks = await mark.count();
  return {
    page,
    marks,
    text: marks > 0 ? ((await mark.first().textContent()) ?? '').trim() : '',
    title: marks > 0 ? await mark.first().getAttribute('title') : null,
  };
}

// R40 (docs/71 D13, CF7): a relay started with -screening-notice says so to
// the server picker's probe, and the picker marks the deployment's row
// "Content screening" — the one place the web app says it. The broadcast
// screen says nothing, and going live is never held up by it.
async function screeningNoticePass({ relayUrl, certHash }) {
  const { browser, page, id } = await startBrowserBroadcast({ relayUrl, certHash, attempt: 'screening' });
  try {
    for (const words of [SCREENING_LABEL, SCREENING_NOTICE_TEXT]) {
      if ((await page.getByText(words).count()) !== 0) {
        fail(`the broadcast screen shows "${words}"; it belongs in the server picker`);
      }
    }
    const picker = await openServerPicker(page.context());
    if (picker.marks !== 1) fail(`the deployment's row shows ${picker.marks} screening marks, want 1`);
    if (picker.text !== SCREENING_LABEL) fail(`the mark reads "${picker.text}", want "${SCREENING_LABEL}"`);
    if (picker.title !== SCREENING_NOTICE_TEXT) {
      fail(`the mark's tooltip reads "${picker.title}", want "${SCREENING_NOTICE_TEXT}"`);
    }
    log(`the server picker marks content screening; ${id} went live with nothing on its screen`);
    writeFileSync(join(OUT, 'server-picker-screening.png'), await picker.page.screenshot());
  } finally {
    await browser.close();
  }
}

// ---------------------------------------------------------------------------
// Muxer check (R22 MF1, docs/27 Decision 10)
// ---------------------------------------------------------------------------

// Bundles the production muxer + MSE presenter with the committed fixture into
// an IIFE, loads it into a blank headless-Chrome page, and asserts the video
// element actually presents frames from the muxed bytes. Chrome's classic
// MediaSource is the stand-in for iPhone's ManagedMediaSource (same
// SourceBuffer contract); only the native-player *presentation* is
// iPhone-manual.
async function muxerCheckScenario() {
  const bundle = join(OUT, 'muxer-check.js');
  const rolldown = join(APP_DIR, 'node_modules', '.bin', 'rolldown');
  if (!existsSync(rolldown)) fail(`${rolldown} not found — run npm ci in ${APP_DIR}`);
  const build = launch('rolldown', rolldown, [
    'src/e2e/muxer-check-entry.ts',
    '--format', 'iife',
    '--platform', 'browser',
    '-o', bundle,
  ], { cwd: APP_DIR });
  await pollFor(
    () => build.exited != null,
    60_000,
    200,
    'the muxer-check bundle build',
  );
  if (build.exited.code !== 0) fail('rolldown failed to bundle the muxer check (see out/rolldown.log)');

  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    wirePageLogs(page, 'console-muxer-check');
    // A localhost origin, fulfilled from memory (no server): `about:blank` is
    // NOT a secure context, and WebCodecs is [SecureContext] — the audio leg
    // needs a real AudioEncoder to produce real Opus packets. localhost is
    // potentially-trustworthy, so this costs one intercepted request.
    await page.route('http://localhost/gawk-muxer-check*', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>muxer check</title>' }),
    );
    // Two passes: the tier this runtime picks on its own (Chrome → Opus), and
    // the AAC tier forced, because that is the one iOS lands on (docs/27
    // finding 4) and the only way to exercise the mp4a/esds boxes in CI.
    for (const tier of ['auto', 'aac']) {
      await runMuxerCheckPass(page, bundle, tier);
    }
  } finally {
    await browser.close();
  }
}

async function runMuxerCheckPass(page, bundle, tier) {
  {
    const suffix = tier === 'aac' ? '?aac=1' : '';
    await page.goto(`http://localhost/gawk-muxer-check${suffix}`);
    await page.addScriptTag({ path: bundle });
    const res = await page.evaluate(() => window.__gawkMuxerCheck());
    writeFileSync(join(OUT, `muxer-check${tier === 'aac' ? '-aac' : ''}.json`), JSON.stringify(res, null, 2));

    const problems = [];
    const check = (ok, msg) => {
      if (!ok) problems.push(msg);
    };
    check(res.videoError === null, `video element errored: ${res.videoError}`);
    // R22 finding 1: a live presentation must declare an infinite duration —
    // without it the native player draws a finite timeline (no LIVE badge) and
    // WebKit treats reaching the buffered end as end-of-media.
    check(res.liveDuration === true, 'the MediaSource did not accept duration = Infinity');
    check(res.durationIsInfinite === true, 'video.duration is not Infinity');
    check(/^video\/mp4; codecs="avc1\./.test(res.mime ?? ''), `mime = ${res.mime}, want an avc1 fMP4 mime`);
    check(res.initSegments === 1, `initSegments = ${res.initSegments}, want 1`);
    check(res.mediaSegments === 18, `mediaSegments = ${res.mediaSegments}, want 18 (the fixture)`);
    check(res.muxErrors === 0, `muxer counted ${res.muxErrors} errors`);
    check(res.appendErrors === 0, `presenter counted ${res.appendErrors} append errors`);
    // segmentsAppended totals both tracks; the video half is the pinned number.
    check(
      res.segmentsAppended - res.audioSegmentsAppended === 19,
      `video segments appended = ${res.segmentsAppended - res.audioSegmentsAppended} ` +
        `(total ${res.segmentsAppended}, audio ${res.audioSegmentsAppended}), want 19 (init + 18 media)`,
    );
    // The two load-bearing verdicts (docs/27 MF1): frames present and the
    // clock advances — buffered-but-black media satisfies neither.
    // The two load-bearing verdicts (docs/27 MF1): frames present and the clock
    // advances — buffered-but-black media satisfies neither. The frame FLOOR is
    // per-pass on purpose: `currentTime` advancing 0.3 s is what proves real
    // playback, while an rVFC count is display-rate-bound and Decision 6 forbids
    // rate-shaped assertions on a 2-core no-GPU runner. The second pass runs after
    // the first has already burned CPU in the same job, and measured 3 frames
    // where the first got 11 — so it asserts flow (frames happen at all) and
    // leaves the rate claim to the first pass.
    const frameFloor = tier === 'aac' ? 3 : 10;
    check(
      res.framesPresented >= frameFloor,
      `only ${res.framesPresented} frames presented, want >= ${frameFloor}`,
    );
    check(res.currentTime >= 0.3, `currentTime = ${res.currentTime}, want >= 0.3 s`);
    // Dimensions come from the SPS via the muxer's init segment.
    check(
      res.videoWidth === 320 && res.videoHeight === 240,
      `video reports ${res.videoWidth}x${res.videoHeight}, want 320x240`,
    );
    // R22 audio (docs/27 finding 2): the Opus track, where this Chrome takes
    // Opus in MP4. The assertions above already carry most of the weight — the
    // element plays only where the two tracks' buffered ranges INTERSECT, so a
    // malformed audio timeline shows up as framesPresented/currentTime failing.
    // These add the audio-specific verdicts on top.
    if (res.audioSupported) {
      check(res.audioPackets > 0, 'no Opus packets were encoded (AudioEncoder unavailable?)');
      const wantMime =
        res.audioTier === 'aac' ? 'audio/mp4; codecs="mp4a.40.2"' : 'audio/mp4; codecs="opus"';
      if (res.audioTier !== 'aac' || res.audioTranscode === 'active') {
        check(res.audioMime === wantMime, `audioMime = ${res.audioMime}, want ${wantMime}`);
      }
      // The AAC tier is the one iOS lands on (docs/27 finding 4). Chrome's AAC
      // *encoder* is platform-dependent, though — present on macOS, absent on the
      // Linux runners ("NotSupportedError: Unsupported codec type") — so where it
      // is missing this pass proves something else that matters just as much: that
      // an audio track producing NOTHING gets dropped instead of holding video
      // hostage through the buffered intersection. Video assertions still apply.
      if (res.audioTier === 'aac' && res.audioTranscode !== 'active') {
        log(
          `muxer check: AAC transcode unavailable here (${res.audioTranscode}: ` +
            `${res.audioTranscodeDetail}) — asserting the audio-drop path instead`,
        );
        check(
          res.audioSegmentsAppended === 0,
          `audio appended ${res.audioSegmentsAppended} segments with a dead transcoder`,
        );
      } else if (res.audioTier === 'aac') {
        check(
          res.audioTranscode === 'active',
          `audio transcode state = ${res.audioTranscode} (${res.audioTranscodeDetail})`,
        );
      }
      const audioRan = res.audioTier !== 'aac' || res.audioTranscode === 'active';
      if (audioRan) {
        check(res.audioTrack, 'the presenter never created the audio SourceBuffer');
        check(
          res.audioMuxHoles === 0,
          `muxer left ${res.audioMuxHoles} audio holes in a clean feed`,
        );
        check(
          res.audioSegmentsAppended >= res.audioMuxSegments,
          `audio appends (${res.audioSegmentsAppended}) < muxed audio segments (${res.audioMuxSegments})`,
        );
      }
    } else {
      // Never a silent skip: an unsupported audio container is a real finding
      // about the runtime, and it is exactly the question iOS answers too.
      log(`muxer check: audio leg SKIPPED — ${res.audioError}`);
    }
    if (problems.length > 0) {
      fail(`muxer-check (${tier}) assertions failed:\n  - ${problems.join('\n  - ')}`);
    }
    log(
      `muxer check ok: ${res.framesPresented} frames presented, currentTime ${res.currentTime.toFixed(2)} s, ` +
        `${res.segmentsAppended} segments appended (${res.mime})` +
        (res.audioSupported
          ? `, audio ${res.audioSegmentsAppended} appended (${res.audioMime}, tier ${res.audioTier})`
          : ', audio unsupported here'),
    );
  }
}

// ---------------------------------------------------------------------------
// Relay-side assertions (tier 1 / when an ops endpoint is reachable)
// ---------------------------------------------------------------------------

async function assertRelaySide(opsUrl, expectedActive = 1) {
  const rsp = await fetch(`${opsUrl}/statusz`);
  if (!rsp.ok) fail(`statusz: HTTP ${rsp.status}`);
  const st = await rsp.json();
  // An exact count of *active* publishers, not a floor. A retried
  // browser-broadcaster attempt leaves its dead predecessor's hub in the GC
  // grace period — inactive entries are expected there, an unexpected active
  // one never is. The count is a parameter because the R25 audio pass runs a
  // second publisher on purpose (docs/28 NA7).
  const entries = Object.values(st.broadcasts ?? {});
  const active = entries.filter((b) => b.publisherActive);
  if (active.length !== expectedActive) {
    fail(`relay shows ${active.length} active broadcasts (${entries.length} total), want ${expectedActive}`);
  }
  const problems = [];
  let framesRelayed = 0;
  let keyframeStreamsIn = 0;
  for (const b of active) {
    // Loopback link: loss here means our frame IDs disagree with the relay's
    // ingress window — a real bug, not network weather. Checked on *every*
    // active publisher: the audio broadcast's ingress is exactly as
    // load-bearing as the first one's, and R25 adds a whole second lane to it.
    if (b.ingressFramesLost !== 0 || b.ingressChunksLost !== 0) {
      problems.push(`ingress loss ${b.ingressFramesLost} frames / ${b.ingressChunksLost} chunks on loopback`);
    }
    if (b.badDatagrams !== 0) problems.push(`relay rejected ${b.badDatagrams} datagrams`);
    framesRelayed += b.framesRelayed;
    keyframeStreamsIn += b.keyframeStreamsIn;
  }
  if (problems.length > 0) fail(`relay-side assertions failed: ${problems.join('; ')}`);
  log(
    `relay side ok: ${framesRelayed} frames relayed, ${keyframeStreamsIn} keyframe streams in, ` +
      `zero ingress loss across ${active.length} publisher(s)`,
  );
}

// ---------------------------------------------------------------------------
// R42 rooms (docs/44 §9 RM4/RM5)
// ---------------------------------------------------------------------------
//
// Everything else about rooms is unit-tested against fakes: the control
// protocol against a scripted WebTransport, the room view against faked
// control and media sessions. What only real processes can show is the
// contract BETWEEN them — that a browser participant's tiles are ordinary
// /subscribe sessions the relay counts like any other, that focus is a gain
// change rather than a re-dial, that a stream hidden under Choose loses its
// subscriber while the other keeps its own, and that None (the old Hide
// videos, R86) really does close every media session while the room keeps
// the participant. The subscriber count
// on /statusz is the load-bearing number: it is the relay's own view, not
// the page's claim about itself.

// Go's flag package prints usage on -h and exits 2; the flag's presence in
// that usage is the version probe.
function pubsimSupportsRooms() {
  const res = spawnSync(PUBSIM_BIN, ['-h'], { encoding: 'utf8' });
  return `${res.stdout ?? ''}${res.stderr ?? ''}`.includes('-room-new');
}

// Tile frame counters from the room view's data attributes: a map from the
// tile's number-key index to its completed-frame count and variant.
async function readTiles(page) {
  return page.$$eval('[data-testid="room-tile"]', (els) =>
    els.map((el) => ({
      index: Number(el.getAttribute('data-broadcast-index')),
      frames: Number(el.getAttribute('data-frames')),
      variant: el.getAttribute('data-variant'),
      status: el.getAttribute('data-status'),
      // R83 Fit: the decoded frame size and the tile's box on the page.
      frameW: Number(el.getAttribute('data-frame-w') ?? 0),
      frameH: Number(el.getAttribute('data-frame-h') ?? 0),
      boxW: el.getBoundingClientRect().width,
      boxH: el.getBoundingClientRect().height,
    })),
  );
}

// The tiles' primary sessions' subscriber keys (random per session, stable
// for its life): unchanged keys across a layout switch mean no tile
// re-dialed. Stripe legs (striped delivery is on by default, and the large
// fixture engages it) are left out: the stripe controller adds and replaces
// them on its own, with no tile remount.
// One sorted key list per active broadcast, in a stable order.
async function relaySubscriberKeys(opsUrl) {
  const { active } = await relayRooms(opsUrl);
  return active
    .map((b) =>
      (b.subscriberDetails ?? [])
        .filter((d) => !d.internal && !d.stripeLeg)
        .map((d) => d.key)
        .filter(Boolean)
        .sort(),
    )
    .sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? ''));
}

const sameKeys = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function relayRooms(opsUrl) {
  const st = await (await fetch(`${opsUrl}/statusz`)).json();
  const active = Object.values(st.broadcasts ?? {}).filter((b) => b.publisherActive);
  const rooms = Object.values(st.rooms ?? {});
  return { active, rooms };
}

async function roomsPass({ relayUrl, certHash, opsUrl }) {
  // Publisher A mints the room; B attaches by code. Both hold their room
  // control session for the process lifetime, so the room's participant
  // count is 2 + the browser.
  const pubA = launch('pubsim-room-a', PUBSIM_BIN, [
    '-url', relayUrl, '-insecure', '-duration', '300s', '-room-new', '-label', 'alpha', '-nick', 'alpha',
  ]);
  const idA = await waitForLine(pubA, /GAWK_PUBSIM_ID=([A-Z0-9]{6})/, 20_000, 'publisher A\'s broadcast code');
  const code = await waitForLine(pubA, /^ROOM ([A-Z0-9]{6}) [0-9a-f]{32}$/m, 20_000, 'the minted room code');
  log(`pubsim A publishing as ${idA}, minted a room`);
  const pubB = launch('pubsim-room-b', PUBSIM_BIN, [
    // The large (1280×720, 16:9) fixture beside A's 320×240 (4:3): two
    // shapes for the Fit step (R83, docs/87).
    '-url', relayUrl, '-insecure', '-duration', '300s', '-room', code, '-label', 'bravo', '-nick', 'bravo',
    '-fixture', 'large',
  ]);
  const idB = await waitForLine(pubB, /GAWK_PUBSIM_ID=([A-Z0-9]{6})/, 20_000, 'publisher B\'s broadcast code');
  log(`pubsim B publishing as ${idB}, attached to the room`);

  await pollFor(
    async () => {
      const { rooms } = await relayRooms(opsUrl);
      return rooms.some((r) => r.attachments === 2);
    },
    15_000,
    500,
    'the relay to show a room with both attachments',
  );

  const browser = await launchBrowser();
  try {
    const context = await newAppContext(browser, { relayUrl, certHash });
    // The nickname prompt is unit-tested; the pass seeds one so the room
    // dials on load, and pins grid and every stream shown so a stale
    // preference cannot steer it (R86: None and the per-room picks).
    await context.addInitScript(() => {
      localStorage.setItem('gawk:nickname', 'e2e');
      localStorage.setItem('gawk:room-mode', 'grid');
      localStorage.removeItem('gawk:room-videos');
      localStorage.removeItem('gawk:room-picks');
    });
    const page = await context.newPage();
    wirePageLogs(page, 'console-rooms');
    await page.goto(`${APP_URL}/#/room/${code}`);

    // Grid: both tiles present and decoding. "Advancing" is two samples a
    // gap apart, per tile — flow, never a rate (Decision 6).
    await pollFor(
      async () => {
        const tiles = await readTiles(page);
        return tiles.length === 2 && tiles.every((t) => t.variant === 'grid' && t.frames > 0);
      },
      45_000,
      1000,
      'both room tiles to decode their first frame',
    );
    const grid1 = await readTiles(page);
    await sleep(SAMPLE_GAP_MS);
    const grid2 = await readTiles(page);
    for (const t1 of grid1) {
      const t2 = grid2.find((t) => t.index === t1.index);
      if (!t2 || t2.frames <= t1.frames) fail(`tile ${t1.index} stopped advancing in grid (${t1.frames} → ${t2?.frames})`);
    }
    log(`grid ok: tiles advanced ${grid1.map((t) => `${t.frames}`).join('/')} → ${grid2.map((t) => `${t.frames}`).join('/')}`);
    const relayGrid = await relayRooms(opsUrl);
    for (const b of relayGrid.active) {
      if (b.subscribers < 1) fail(`relay shows ${b.subscribers} subscribers on an active broadcast while the grid shows it`);
    }
    writeFileSync(join(OUT, 'room-grid.png'), await page.screenshot());
    const gridKeys = await relaySubscriberKeys(opsUrl);
    if (gridKeys.length !== 2 || gridKeys.some((k) => k.length === 0)) {
      fail(`grid: expected primary subscriber keys on both broadcasts, got ${JSON.stringify(gridKeys)}`);
    }

    // R83 Fit (docs/87): each tile's box takes its decoded frame's shape
    // (4:3 and 16:9 here), and the switch moves tiles without a re-dial.
    // The footer has faded over the grid's sampling gap; any pointer
    // activity brings it back.
    await page.mouse.move(40, 40);
    await page.mouse.move(60, 60);
    await page.getByRole('radio', { name: 'Fit' }).click();
    await pollFor(
      async () => {
        const tiles = await readTiles(page);
        return (
          tiles.length === 2 &&
          tiles.every(
            (t) => t.variant === 'grid' && t.frameW > 0 && t.frameH > 0 && Math.abs(t.boxW / t.boxH / (t.frameW / t.frameH) - 1) < 0.02,
          )
        );
      },
      5_000,
      200,
      'every Fit tile to take its stream\'s shape',
    );
    const fitTiles = await readTiles(page);
    const shapesSeen = new Set(fitTiles.map((t) => (t.frameW / t.frameH).toFixed(2)));
    if (shapesSeen.size !== 2) fail(`Fit step expected two stream shapes, saw ${[...shapesSeen].join(', ')}`);
    if (!sameKeys(await relaySubscriberKeys(opsUrl), gridKeys)) fail('Fit re-dialed: a subscriber session changed on the switch');
    log(`fit ok: ${fitTiles.map((t) => `${t.frameW}×${t.frameH} in ${Math.round(t.boxW)}×${Math.round(t.boxH)}`).join(', ')}`);
    writeFileSync(join(OUT, 'room-fit.png'), await page.screenshot());

    // Focus by number key. The sessions persist across the switch (docs/44
    // §4.7: audio follows the mode, media does not re-dial), so the newly
    // focused tile keeps counting from where it was — within one keyframe
    // interval it must have advanced, and the relay must still count both.
    await page.keyboard.press('2');
    await pollFor(
      async () => {
        const tiles = await readTiles(page);
        const focused = tiles.find((t) => t.index === 2);
        return focused?.variant === 'focus' && tiles.find((t) => t.index === 1)?.variant === 'small';
      },
      3_000,
      100,
      'tile 2 to take focus',
    );
    const focus1 = await readTiles(page);
    await pollFor(
      async () => {
        const now = await readTiles(page);
        return now.find((t) => t.index === 2).frames > focus1.find((t) => t.index === 2).frames;
      },
      5_000,
      200,
      'the focused tile to advance after the switch',
    );
    const relayFocus = await relayRooms(opsUrl);
    for (const b of relayFocus.active) {
      if (b.subscribers < 1) fail('focus re-dialed: an active broadcast lost its subscriber on the switch');
    }
    if (!sameKeys(await relaySubscriberKeys(opsUrl), gridKeys)) fail('focus re-dialed: a subscriber session changed on the switch');
    log('focus ok: key 2 focused tile 2 and it kept advancing');
    writeFileSync(join(OUT, 'room-focus.png'), await page.screenshot());

    // R86 (docs/90): hide bravo under Choose. Its tile goes and the relay
    // counts no subscriber on its broadcast, while alpha keeps its own: a
    // hidden stream is unsubscribed, not just not drawn. /statusz keys
    // broadcasts by an HMAC, so the check is "one at zero, one not".
    const participantsBefore = relayFocus.rooms.find((r) => r.attachments === 2)?.participants ?? 0;
    await page.getByRole('button', { name: /^What to show:/ }).click();
    await page.getByRole('radio', { name: 'Choose' }).click();
    await page.getByRole('checkbox', { name: 'bravo' }).click();
    await pollFor(async () => (await readTiles(page)).length === 1, 5_000, 200, "bravo's tile to unmount");
    await pollFor(
      async () => {
        const { active } = await relayRooms(opsUrl);
        const subs = active.map((b) => b.subscribers).sort((a, b) => a - b);
        return active.length === 2 && subs[0] === 0 && subs[1] >= 1;
      },
      15_000,
      500,
      'the relay to count zero subscribers on the hidden broadcast and at least one on the other',
    );
    log('choose ok: bravo hidden, its broadcast has no subscriber, alpha kept its own');
    writeFileSync(join(OUT, 'room-choose.png'), await page.screenshot());

    // None (the old Hide videos): no tiles, and — the relay's word for it —
    // zero subscribers on both broadcasts, while the room still counts the
    // browser's control session among its participants.
    await page.getByRole('radio', { name: 'None' }).click();
    await pollFor(async () => (await readTiles(page)).length === 0, 5_000, 200, 'the tiles to unmount');
    await pollFor(
      async () => {
        const { active } = await relayRooms(opsUrl);
        return active.length === 2 && active.every((b) => b.subscribers === 0);
      },
      15_000,
      500,
      'the relay to count zero subscribers on both broadcasts after None',
    );
    const { rooms: roomsHidden } = await relayRooms(opsUrl);
    const room = roomsHidden.find((r) => r.attachments === 2);
    if (!room) fail('the room disappeared from /statusz while a participant was in it');
    if (room.participants !== participantsBefore) {
      fail(`None changed the room's participant count (${participantsBefore} → ${room.participants}); the control session must stay`);
    }
    if (room.participants < 1) fail('the room counts no participants while the browser is in it');
    log(`none ok: zero subscribers on both broadcasts, room still holds ${room.participants} participant(s) (2 are the publishers)`);
    writeFileSync(join(OUT, 'room-hidden.png'), await page.screenshot());

    // Leave: the participant count drops by exactly one.
    await page.getByRole('button', { name: 'Leave', exact: true }).click();
    await pollFor(async () => (await page.evaluate(() => window.location.hash)) === '#/', 5_000, 100, 'the leave to land home');
    await pollFor(
      async () => {
        const { rooms } = await relayRooms(opsUrl);
        const r = rooms.find((x) => x.attachments === 2);
        return r != null && r.participants === participantsBefore - 1;
      },
      10_000,
      500,
      'the room to drop the browser participant after Leave',
    );
    log('leave ok: the room dropped one participant');
  } finally {
    await browser.close();
  }
}

// R42 D8 (docs/44 §11.1): the gated static room, against the real relay.
//
// This is the one room state no unit test can prove: it exists precisely
// BECAUSE no command is sent, so there is nothing on the wire to assert — the
// whole claim is "the relay withheld ATTACH_OK, and the UI said so". Faking
// the snapshot proves the copy renders; only a real -rooms-file room proves
// the flag arrives clear in the first place, that the participant is admitted
// anyway (a watcher, not a refusal), and that the secret typed in the room
// re-dials into a real attachment.
async function roomsGatedPass({ relayUrl, certHash, opsUrl }) {
  const { browser, page, id } = await startBrowserBroadcast({ relayUrl, certHash, attempt: 'gated' });
  try {
    // Join the gated room by code with NO secret — the reported flow.
    await page.getByRole('button', { name: 'Room' }).click();
    await page.getByRole('textbox', { name: 'Room code or link' }).fill(GATED_ROOM_CODE);
    await page.getByRole('button', { name: 'Join', exact: true }).click();
    // D10: the nickname is asked BEFORE the first dial, so nothing reaches
    // the relay until it is answered. A guest is one click and keeps the
    // pass free of a remembered-nickname side effect.
    await page.getByRole('button', { name: 'Join as a guest' }).click();

    // The room admits us: a participant with nothing attached. That pair of
    // figures IS the bug's shape on the relay side.
    const gatedRoom = async () => {
      const { rooms } = await relayRooms(opsUrl);
      return rooms.find((r) => r.participants >= 1) ?? null;
    };
    await pollFor(async () => (await gatedRoom()) != null, 20_000, 500, 'the relay to list the gated room with our participant');
    const joined = await gatedRoom();
    if (joined.attachments !== 0) {
      fail(`the gated room attached the stream without the secret (attachments=${joined.attachments})`);
    }

    // …and the page says so, instead of sitting there looking normal.
    await page
      .getByText('Your stream isn’t in this room')
      .waitFor({ state: 'visible', timeout: 10_000 });
    const tiles = await readTiles(page);
    if (tiles.length !== 0) fail(`gated out, but the stage shows ${tiles.length} tile(s)`);
    log(`gated ok: in the room as a participant, 0 attachments, and the page says why (broadcast ${id})`);
    writeFileSync(join(OUT, 'rooms-gated-card.png'), await page.screenshot());

    // Scoped to the dialog: the broadcast page's own room panel carries an
    // "Attach secret" field too, and it stays mounted behind the room view.
    const secretDialog = page.locator('[role="dialog"][aria-label="Attach secret for this room"]');
    const typeSecret = async (secret) => {
      await page.getByRole('button', { name: 'Enter the secret' }).click();
      await secretDialog.waitFor({ state: 'visible', timeout: 5_000 });
      await secretDialog.getByLabel('Attach secret').fill(secret);
      await secretDialog.getByRole('button', { name: 'Attach' }).click();
    };

    // A WRONG secret is a different state, and the relay decides it: a gated
    // room refuses the grant at join (403, docs/44 §11.1), so the re-dial
    // fails outright rather than landing us back in the room ungranted.
    await typeSecret('not-the-secret');
    await page.getByText('That secret didn’t work').waitFor({ state: 'visible', timeout: 15_000 });
    // Never a page reload here: this page is running a live broadcast.
    if (await page.getByRole('button', { name: 'Retry' }).isVisible().catch(() => false)) {
      fail('the refused-secret card offers Retry, which reloads and kills the live broadcast');
    }
    log('wrong secret ok: the relay refused the re-dial, and the card names the secret');
    writeFileSync(join(OUT, 'rooms-gated-wrong-secret.png'), await page.screenshot());

    // …and the way out keeps the broadcast alive: another secret, no reload.
    // (The card's other action returns to the live page; "Retry" — which
    // reloads and would kill the broadcast — is deliberately not offered
    // here.) This is also the right secret's path, so the attach below is
    // reached from the refused state, not from a fresh join.
    await page.getByRole('button', { name: 'Try another secret' }).click();
    await secretDialog.waitFor({ state: 'visible', timeout: 5_000 });
    await secretDialog.getByLabel('Attach secret').fill(GATED_ROOM_SECRET);
    await secretDialog.getByRole('button', { name: 'Attach' }).click();
    await pollFor(
      async () => {
        const r = await gatedRoom();
        return r != null && r.attachments === 1;
      },
      20_000,
      500,
      'the relay to carry the attachment after the secret',
    );
    await pollFor(async () => (await readTiles(page)).length === 1, 15_000, 500, 'the own tile to appear on the stage');
    if (await page.getByText('Your stream isn’t in this room').isVisible().catch(() => false)) {
      fail('the gated copy is still on screen after the stream attached');
    }
    log('secret ok: the re-dial attached the stream and the gated copy is gone');
    writeFileSync(join(OUT, 'rooms-gated-attached.png'), await page.screenshot());

    // Leave takes the stream out of the room, and the broadcast keeps
    // running. The relay keeps an attachment across a session end on purpose
    // (a reload must not detach — docs/44 §4.4), so a leave that only closed
    // the control session left the stream playing to everyone in the room.
    // The footer fades after the idle period; a pointer move brings it back.
    await page.mouse.move(400, 300);
    await page.getByRole('button', { name: 'Leave', exact: true }).click();
    await pollFor(
      async () => {
        const { rooms } = await relayRooms(opsUrl);
        return rooms.every((r) => r.attachments === 0 && r.participants === 0);
      },
      15_000,
      500,
      'the relay to drop the attachment and the participant after Leave',
    );
    const { active } = await relayRooms(opsUrl);
    if (active.length !== 1) fail(`Leave should leave the broadcast running (active publishers=${active.length})`);
    await page.getByRole('button', { name: 'Stop streaming' }).waitFor({ state: 'visible', timeout: 10_000 });
    log('leave ok: the stream is out of the room, the broadcast is still live');
    writeFileSync(join(OUT, 'rooms-gated-left.png'), await page.screenshot());
  } finally {
    await browser.close();
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

// R102 (docs/105 §2): nothing outside the area leaves the machine.
const PART_SOURCE = { width: 2560, height: 1080 };

// In the broadcaster's page, before the app: getDisplayMedia answers with a
// canvas playing the screen, and every frame given to a VideoEncoder is
// checked for red.
function installPartSource({ width, height }) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const state = { area: null, still: false, encoded: 0, uncopied: 0, red: [], sizes: new Set() };
  window.__part = state;
  let tick = 0;
  let last = '';
  const draw = () => {
    // The page is on the screen: its editor shows the outside colour.
    const editing = document.querySelector('[data-testid="area-editor"]') !== null;
    const key = JSON.stringify([editing, state.area]);
    if (state.still && key === last) return;
    last = key;
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, width, height);
    if (!editing && state.area) {
      const { x, y, w, h } = state.area;
      ctx.fillStyle = '#00a000';
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = '#0000ff';
      ctx.fillRect(x + w / 2 - 60 + (tick++ % 60), y + h / 2 - 60, 120, 120);
    }
  };
  setInterval(draw, 33);
  draw();
  navigator.mediaDevices.getDisplayMedia = async () => canvas.captureStream(30);

  const probe = new OffscreenCanvas(160, 90);
  const pctx = probe.getContext('2d', { willReadFrequently: true });
  const encode = VideoEncoder.prototype.encode;
  VideoEncoder.prototype.encode = function (frame, opts) {
    state.encoded++;
    if (frame.codedWidth > frame.displayWidth || frame.codedHeight > frame.displayHeight) state.uncopied++;
    state.sizes.add(`${frame.displayWidth}x${frame.displayHeight}`);
    // The four edges at their own pixels, then the whole picture.
    const { displayWidth: w, displayHeight: h } = frame;
    for (const [name, rect] of [
      ['left', [0, 0, 1, h]],
      ['right', [w - 1, 0, 1, h]],
      ['top', [0, 0, w, 1]],
      ['bottom', [0, h - 1, w, 1]],
      ['all', [0, 0, w, h]],
    ]) {
      pctx.drawImage(frame, ...rect, 0, 0, 160, 90);
      const { data } = pctx.getImageData(0, 0, 160, 90);
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 60 && data[i] > data[i + 1]) {
          state.red.push(`frame ${state.encoded} ${name} rgb(${data[i]},${data[i + 1]},${data[i + 2]})`);
          break;
        }
      }
    }
    return encode.call(this, frame, opts);
  };
}

// The share of red in a viewer screenshot, and whether it shows the area.
function viewerColours(png) {
  const { data, width, height } = PNG.sync.read(png);
  let red = 0;
  let green = 0;
  for (let i = 0; i < width * height * 4; i += 4) {
    if (data[i] > 90 && data[i] > data[i + 1] * 1.5 && data[i] > data[i + 2] * 1.5) red++;
    else if (data[i + 1] > 90 && data[i + 1] > data[i] * 1.5) green++;
  }
  return { red: red / (width * height), green: green / (width * height) };
}

// The captured screen: grey, with what the page shows as a window on it.
function installPageSource({ ignoreCrop, width = 1600, height = 900 }) {
  navigator.mediaDevices.getDisplayMedia = async () => {
    const screen = document.createElement('canvas');
    screen.width = width;
    screen.height = height;
    const ctx = screen.getContext('2d', { alpha: false });
    setInterval(() => {
      ctx.fillStyle = '#888';
      ctx.fillRect(0, 0, screen.width, screen.height);
      const page = document.querySelector('canvas[aria-label="Test picture"]');
      if (page) ctx.drawImage(page, 100, 60);
    }, 33);
    return screen.captureStream(30);
  };
  if (!ignoreCrop) return;
  const encode = VideoEncoder.prototype.encode;
  VideoEncoder.prototype.encode = function (frame, options) {
    if (frame.codedWidth === frame.displayWidth && frame.codedHeight === frame.displayHeight) return encode.call(this, frame, options);
    const whole = new VideoFrame(frame, {
      visibleRect: { x: 0, y: 0, width: frame.codedWidth, height: frame.codedHeight },
      displayWidth: frame.displayWidth,
      displayHeight: frame.displayHeight,
    });
    encode.call(this, whole, options);
    whole.close();
  };
}

async function areaCropWidePass({ relayUrl, certHash }) {
  const check = async (ignoreCrop) => {
    const browser = await launchBrowser();
    try {
      const page = await (await newAppContext(browser, { relayUrl, certHash })).newPage();
      wirePageLogs(page, `console-area-crop-wide${ignoreCrop ? '-ignored' : ''}`);
      await page.addInitScript(installPageSource, { ignoreCrop, width: 2400, height: 720 });
      await page.setViewportSize({ width: 2280, height: 600 });
      await page.goto(`${APP_URL}/#/debug/area-crop`);
      const results = page.getByTestId('area-crop-results');
      await page.getByRole('button', { name: '3. Check a wide area' }).click();
      let step = '';
      await pollFor(async () => {
        const now = await page.getByRole('status').textContent();
        if (now !== step) log(`  ${(step = now)}`);
        return (await results.textContent()).includes('Wide area');
      }, 180_000, 300, 'the wide area');
      const text = await results.textContent();
      log(`wide area${ignoreCrop ? ', crop ignored' : ''}:\n${text}`);
      const want = `Wide area, A (the encoder scales): ${ignoreCrop ? 'FAIL' : 'PASS'}`;
      if (!text.includes(want)) fail(`want "${want}"`);
      // B only has to be answered: a canvas track is shrunk on paper alone
      // here (its pictures keep their pixels), which rules B out.
      if (!/Wide area, B \(a smaller capture\): (PASS|NOT POSSIBLE|FAIL)/.test(text)) fail('B was not answered');
      if (!text.includes('smaller capture          pictures are')) fail('the age of the smaller capture is missing');
    } finally {
      await browser.close();
    }
  };
  await check(false);
  await check(true);
}

async function areaCropPass({ relayUrl, certHash }) {
  const check = async (ignoreCrop) => {
    const browser = await launchBrowser();
    try {
      const page = await (await newAppContext(browser, { relayUrl, certHash })).newPage();
      wirePageLogs(page, `console-area-crop${ignoreCrop ? '-ignored' : ''}`);
      await page.addInitScript(installPageSource, { ignoreCrop });
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto(`${APP_URL}/#/debug/area-crop`);
      const results = page.getByTestId('area-crop-results');
      const text = async () => (await results.textContent().catch(() => '')) ?? '';
      const toggle = page.getByRole('checkbox');
      const want = ignoreCrop ? 'FAIL' : 'PASS';
      const run = async (button, title, last) => {
        await page.getByRole('button', { name: button }).click();
        await pollFor(async () => (await text()).includes(last) || (await text()).includes(`${title}: did not`), 90_000, 300, title);
        await pollFor(async () => (await page.getByRole('status').textContent()) === '', 10_000, 100, `${title} to end`);
        log(`${title}${ignoreCrop ? ', crop ignored' : ''}:\n${await text()}`);
        if (!(await text()).includes(`${title}: ${want}`)) fail(`${title}: want ${want}`);
      };
      await run('1. Check with a drawn picture', 'Drawn picture', 'Drawn picture:');
      if (!(await toggle.isDisabled())) fail('the drawn picture alone unlocked the switch');
      // A failed check has nothing to time that matters here.
      if (!ignoreCrop) await run('2. Check with this screen', 'Captured screen', 'Cost,');
      else {
        await page.getByRole('button', { name: '2. Check with this screen' }).click();
        await pollFor(async () => (await text()).includes('Captured screen:'), 60_000, 300, 'the captured screen');
        if (!(await text()).includes('Captured screen: FAIL')) fail(`an ignored crop was not noticed:\n${await text()}`);
      }
      await page.screenshot({ path: join(OUT, `area-crop${ignoreCrop ? '-ignored' : ''}.png`) });
      if ((await toggle.isDisabled()) !== ignoreCrop) fail(`the switch is ${ignoreCrop ? 'on offer after a failed' : 'locked after a passed'} check`);
      if (ignoreCrop) return;
      await toggle.check();
      if ((await page.evaluate(() => localStorage.getItem('gawk:area-crop'))) !== 'direct') fail('the switch was not kept');
    } finally {
      await browser.close();
    }
  };
  await Promise.all([check(false), check(true)]);
  await partOfScreenPass({ relayUrl, certHash, direct: true });
}

async function partOfScreenPass({ relayUrl, certHash, direct = false }) {
  const browser = await launchBrowser();
  let watcher = null;
  let page = null;
  try {
    const context = await newAppContext(browser, { relayUrl, certHash });
    page = await context.newPage();
    wirePageLogs(page, 'console-part-broadcaster');
    await page.addInitScript(installPartSource, PART_SOURCE);
    if (direct) await page.addInitScript(() => localStorage.setItem('gawk:area-crop', 'direct'));
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${APP_URL}/#/broadcast`);
    const state = () => page.evaluate(() => ({ ...window.__part, sizes: [...window.__part.sizes] }));
    const inside = (area) => page.evaluate((a) => void (window.__part.area = a), area);
    const button = (name) => page.getByRole('button', { name, exact: true });
    const size = page.locator('[data-testid="area-editor"] [role="status"]');

    await page.screenshot({ path: join(OUT, 'part-start.png') });
    await button('Share part of a screen').click();
    await page.getByTestId('area-editor').waitFor({ timeout: 30_000 });
    await sleep(1500);
    if ((await state()).encoded !== 0) fail('frames were encoded before an area was chosen');
    if (!(await button('Go live').isDisabled())) fail('Go live is offered without an area');
    await button('16:9 area').click();
    if ((await size.textContent()) !== '1920 × 1080') fail(`the 16:9 area is ${await size.textContent()}`);
    await page.screenshot({ path: join(OUT, 'part-editor.png') });
    await inside({ x: 320, y: 0, w: 1920, h: 1080 });
    await button('Go live').click();

    const code = page.locator('code').first();
    await pollFor(async () => /^[A-Z0-9]{6}$/.test(((await code.textContent().catch(() => '')) ?? '').trim()), 30_000, 200, 'the LIVE stage');
    const id = (await code.textContent()).trim();
    await pollFor(async () => (await state()).encoded > 30, 20_000, 200, 'encoded frames');
    log(`part of a screen is LIVE as ${id}`);
    await page.screenshot({ path: join(OUT, 'part-live.png') });

    // Its own browser: a second tab would push the broadcaster's into the
    // background, where the page neither paints nor takes clicks normally.
    watcher = await launchBrowser();
    const viewer = await (await newAppContext(watcher, { relayUrl, certHash })).newPage();
    wirePageLogs(viewer, 'console-part-viewer');
    await viewer.goto(`${APP_URL}/#/view/${id}`);
    const canvas = viewer.locator('canvas').first();
    const look = async () => viewerColours(await canvas.screenshot());
    const seesArea = (what) => pollFor(async () => (await look()).green > 0.3, 20_000, 300, what);
    await seesArea('the area at the viewer');
    // Watches the viewer until `done`, failing on any red.
    const watchWhile = async (what, work) => {
      let running = true;
      const watching = (async () => {
        let looks = 0;
        while (running) {
          const c = await look();
          looks++;
          if (c.red > 0.001) fail(`${what}: the viewer shows the outside (${(c.red * 100).toFixed(2)} % red)`);
        }
        return looks;
      })();
      watching.catch(() => {}); // reported below, or behind work()'s own failure
      try {
        await work();
      } finally {
        running = false;
      }
      log(`${what}: ${await watching} viewer pictures, none with the outside`);
    };

    const edit = async (what, area, act, wantSize, { cancel = false } = {}) => {
      await watchWhile(what, async () => {
        // By keyboard: the bar fades, and on a slow machine it is gone again
        // before a click that follows a mouse move.
        await button('Change area').focus();
        await page.keyboard.press('Enter');
        await page.getByTestId('area-editor').waitFor();
        await sleep(400); // what was in the encoder's queue at the hold
        const held = (await state()).encoded;
        await sleep(1500);
        await act();
        if ((await state()).encoded !== held) fail(`${what}: frames were encoded while the editor was open`);
        if (!cancel && (await size.textContent()) !== wantSize) fail(`${what}: the editor says ${await size.textContent()}, want ${wantSize}`);
        await inside(area);
        await button(cancel ? 'Cancel' : 'Share this area').click();
        await pollFor(async () => (await state()).encoded > held, 5000, 100, `${what}: a picture after the edit`);
        await sleep(1500);
      });
      await seesArea(`${what}: the area at the viewer`);
    };
    const press = async (key, times) => {
      await page.getByTestId('area').focus();
      for (let i = 0; i < times; i++) await page.keyboard.press(key);
    };
    await edit('move', { x: 120, y: 0, w: 1920, h: 1080 }, () => press('ArrowLeft', 10), '1920 × 1080');
    await edit('cancel', { x: 120, y: 0, w: 1920, h: 1080 }, () => press('ArrowRight', 5), '', { cancel: true });
    // A still screen: only the picture kept from it can show the new area.
    await page.evaluate(() => void (window.__part.still = true));
    await edit('resize', { x: 120, y: 0, w: 1720, h: 880 }, () => press('Shift+ArrowLeft', 10).then(() => press('Shift+ArrowUp', 10)), '1720 × 880');

    const end = await state();
    if (end.red.length > 0) fail(`the outside was encoded in ${end.red.length} pictures: ${end.red.slice(0, 5).join('; ')}`);
    if (direct ? end.uncopied !== end.encoded : end.uncopied !== 0) fail(`${end.uncopied} of ${end.encoded} pictures were cut without a copy`);
    log(`part of a screen ok${direct ? ', without a copy' : ''}: ${end.encoded} frames encoded (${end.sizes.join(', ')}), none with the outside colour`);
  } catch (e) {
    await page?.screenshot({ path: join(OUT, 'part-failure.png') }).catch(() => {});
    const videos = await page
      ?.evaluate(() => [...document.querySelectorAll('video')].map((v) => `${v.closest('dialog') ? 'editor' : 'page'} ${v.videoWidth}x${v.videoHeight} ready=${v.readyState} paused=${v.paused} track=${v.srcObject?.getVideoTracks()[0]?.readyState}`))
      .catch((x) => [String(x)]);
    log(`the broadcaster's videos at the failure: ${videos?.join('; ')}`);
    throw e;
  } finally {
    await watcher?.close();
    await browser.close();
  }
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  watchdog = setTimeout(() => {
    console.error(`[e2e] watchdog: run exceeded ${WATCHDOG_MS / 1000}s, aborting`);
    cleanup();
    process.exit(1);
  }, WATCHDOG_MS);

  // R74: the local relay switch runs as its own script, with its own stack.
  if (POP_SWITCH_CHECK) {
    const args = process.argv.slice(2).filter((a) => a !== '--pop-switch');
    const r = spawnSync(process.execPath, [join(HERE, 'pop-switch.mjs'), ...args], { stdio: 'inherit' });
    if (r.status !== 0) fail(`pop-switch.mjs failed (exit ${r.status ?? r.signal})`);
    log('PASS');
    return;
  }

  // R22: the muxer check is self-contained — bundle, browser, verdict.
  if (MUXER_CHECK) {
    await muxerCheckScenario();
    log('PASS');
    return;
  }

  // R42: the rooms pass needs a pubsim that can mint. An older binary is a
  // clean skip, not a failure — the contract is built beside this harness.
  if (ROOMS_CHECK && !pubsimSupportsRooms()) {
    log('SKIP: gawk-pubsim -h lists no -room-new; rebuild it from gawk-server to run the rooms pass');
    log('PASS');
    return;
  }

  let relayUrl, certHash, id, opsUrl;
  if (EXTERNAL) {
    relayUrl = process.env.GAWK_E2E_URL ?? fail('external mode needs GAWK_E2E_URL');
    certHash = process.env.GAWK_E2E_CERT_HASH ?? fail('external mode needs GAWK_E2E_CERT_HASH');
    id = process.env.GAWK_E2E_ID ?? fail('external mode needs GAWK_E2E_ID');
    opsUrl = process.env.GAWK_E2E_OPS ?? null;
  } else {
    relayUrl = `https://127.0.0.1:${RELAY_PORT}`;
    opsUrl = `http://127.0.0.1:${OPS_PORT}`;
    const relayArgs = [
      '-dev-cert',
      '-addr', `127.0.0.1:${RELAY_PORT}`,
      '-metrics-addr', `127.0.0.1:${OPS_PORT}`,
    ];
    // R28: the key's presence IS the feature switch. Every other pass runs
    // without it, which is what makes the zero-request assertion in
    // browserScenario a real check.
    if (TELEMETRY_CHECK) relayArgs.push('-telemetry-key', TELEMETRY_KEY);
    // R42: the room routes exist only with the flag on (docs/44 D17).
    if (ROOMS_CHECK || ROOMS_GATED_CHECK) relayArgs.push('-rooms');
    // The deep-buffer pass asks for DEEP_BUFFER_CONFIG_MS, above the 3 s
    // default window.
    if (RESILIENT_VIEWER_PASS) relayArgs.push('-dvr-window', DEEP_BUFFER_DVR_WINDOW);
    // R40: the screening notice is off unless asked for; every other pass is
    // its control.
    if (SCREENING_NOTICE_CHECK) relayArgs.push('-screening-notice');
    // R42 D8: the static room, from the file source — the shape an operator
    // writes where there is no Kubernetes API, and the only way to get a
    // gated room without a cluster.
    if (ROOMS_GATED_CHECK) {
      const roomsFile = join(OUT, 'rooms.json');
      writeFileSync(
        roomsFile,
        JSON.stringify([{ code: GATED_ROOM_CODE, displayName: 'Gated e2e room', attachSecret: GATED_ROOM_SECRET }]),
      );
      relayArgs.push('-rooms-file', roomsFile);
    }
    const relay = launch('relay', SERVER_BIN, relayArgs);
    // Decision 5: scrape the ephemeral dev cert's hash from the startup log
    // and seed it into the app's serverCertificateHashes setting.
    certHash = await waitForLine(relay, /cert_hash_hex\W*"?([0-9a-f]{64})/, 15_000, 'the dev cert hash');
    await waitForHttp(`${opsUrl}/healthz`, 15_000, 'the relay ops endpoint');

    if (TELEMETRY_CHECK) {
      if (!existsSync(TELEMETRY_BIN)) {
        fail(`${TELEMETRY_BIN} not found — build it: (cd gawk-telemetry && go build -o ../e2e/bin/gawk-telemetry ./cmd/gawk-telemetry)`);
      }
      // A fresh store per run. Sessions are permanent by design (rollups are
      // never pruned), so a re-run against a dirty directory sees the previous
      // run's sessions and fails its join assertion for a reason that has
      // nothing to do with the product — and a test that fails confusingly is
      // a test that gets ignored.
      const dataDir = join(OUT, 'telemetry-data');
      rmSync(dataDir, { recursive: true, force: true });
      mkdirSync(dataDir, { recursive: true });
      launch('telemetry', TELEMETRY_BIN, [
        '-telemetry-key', TELEMETRY_KEY,
        '-ingest-addr', `127.0.0.1:${TM_INGEST_PORT}`,
        '-read-addr', `127.0.0.1:${TM_READ_PORT}`,
        '-data-dir', dataDir,
        // Static, not the headless Service: there is one relay here and DNS
        // resolution is the cluster's problem, not this harness's.
        '-relay-addrs', `127.0.0.1:${OPS_PORT}`,
        '-scrape-interval', '2s',
        // MUST exceed the client's 10 s flush interval. A shorter idle
        // finalizes a live session between its own flushes, and every later
        // batch then arrives for an already-finalized session — which is how
        // the first run of this pass produced THREE rollup rows for one
        // viewer. Short enough to still finalize inside the run (the sweep
        // cadence follows this knob).
        '-session-idle', '15s',
        // The harness serves the app from a different port, so this exercises
        // the split-origin path D1 documents — including the preflight, which
        // is the part that would silently break.
        '-cors-origin', APP_URL,
        '-log-level', 'debug',
      ]);
      await waitForHttp(`http://127.0.0.1:${TM_INGEST_PORT}/healthz`, 15_000, 'the telemetry ingest listener');
      log(`telemetry service up: ingest :${TM_INGEST_PORT}, read :${TM_READ_PORT}`);
    }

    if (!BROWSER_BROADCAST && !ROOMS_CHECK && !ROOMS_GATED_CHECK && !SCREENING_NOTICE_CHECK && !PART_OF_SCREEN && !AREA_CROP && !AREA_CROP_WIDE) {
      const pubsim = launch('pubsim', PUBSIM_BIN, [
        '-url', relayUrl,
        '-insecure',
        '-duration', '600s',
      ]);
      id = await waitForLine(pubsim, /GAWK_PUBSIM_ID=([A-Z0-9]{6})/, 20_000, 'the broadcast code');
      log(`pubsim publishing as ${id}`);
    }
  }

  const vite = join(APP_DIR, 'node_modules', '.bin', 'vite');
  if (!existsSync(vite)) fail(`${vite} not found — run npm ci in ${APP_DIR}`);
  if (!existsSync(join(APP_DIR, 'dist', 'index.html'))) {
    fail(`${APP_DIR}/dist missing — run npm run build in ${APP_DIR}`);
  }
  launch('preview', vite, ['preview', '--port', String(PREVIEW_PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: APP_DIR,
  });
  await waitForHttp(APP_URL, 20_000, 'vite preview');

  // R42 (docs/44 RM4): the room view needs the preview server above and its
  // own publishers (two pubsims, one of which mints the room), so it runs
  // here rather than inside the relay block.
  if (ROOMS_CHECK) {
    await roomsPass({ relayUrl, certHash, opsUrl });
    log('PASS');
    return;
  }

  // R42 D8: the gated static room. Its publisher is the browser itself, so
  // it needs the preview server too.
  if (ROOMS_GATED_CHECK) {
    await roomsGatedPass({ relayUrl, certHash, opsUrl });
    log('PASS');
    return;
  }

  // R40: the browser is the publisher, so it needs the preview server too.
  if (SCREENING_NOTICE_CHECK) {
    await screeningNoticePass({ relayUrl, certHash });
    log('PASS');
    return;
  }

  if (AREA_CROP_WIDE) {
    await areaCropWidePass({ relayUrl, certHash });
    log('PASS');
    return;
  }

  if (AREA_CROP) {
    await areaCropPass({ relayUrl, certHash });
    log('PASS');
    return;
  }

  if (PART_OF_SCREEN) {
    await partOfScreenPass({ relayUrl, certHash });
    log('PASS');
    return;
  }

  await desktopHandoffCheck({ relayUrl, certHash });

  // Z5: the browser publishes. Same one-retry policy as the viewer scenario
  // (fresh browser, never the relay); a retry mints a fresh broadcast ID and
  // the predecessor's hub sits out its GC grace period, which the relay-side
  // assertion tolerates by keying on *active* publishers.
  let publisherBrowser = null;
  let expectedCodec = 'avc1.42C00D';
  if (BROWSER_BROADCAST) {
    expectedCodec = /^avc1\./;
    let res;
    try {
      res = await broadcasterScenario({ relayUrl, certHash, attempt: 1 });
    } catch (err) {
      log(`RETRY: broadcaster scenario attempt 1 failed: ${err.message ?? err}`);
      res = await broadcasterScenario({ relayUrl, certHash, attempt: 2 });
    }
    publisherBrowser = res.browser;
    id = res.id;
  }

  // Up to `retries` in-harness retries, relaunching the browser but never the
  // relay or the publisher (Decision 8). Every failed attempt is logged
  // loudly; only the last failure is fatal.
  const runViewer = async (label, retries, opts) => {
    let lastErr;
    for (let attempt = 1; attempt <= retries + 1; attempt++) {
      try {
        // The attempt tag names this pass's artifacts (console log, both
        // diagnostics JSONs, the screenshot), so the two passes never
        // overwrite each other's failure evidence.
        const tag = label ? `${label}-${attempt}` : String(attempt);
        await browserScenario({ relayUrl, certHash, id, attempt: tag, expectedCodec, ...opts });
        return;
      } catch (err) {
        lastErr = err;
        if (attempt <= retries) {
          log(`RETRY: ${label || 'browser'} scenario attempt ${attempt} failed: ${err.message ?? err}`);
        }
      }
    }
    throw lastErr;
  };

  // Set once the R25 audio publisher is up: the relay-side assertion counts
  // active publishers exactly, and this pass deliberately runs a second one.
  let audioPublisherLive = false;
  // Same bookkeeping for the R30 large-frame publisher (a third).
  let stripePublisherLive = false;

  try {
    if (TELEMETRY_CHECK) {
      // One viewer, held long enough for the collector's 10 s flush to fire
      // twice. The dwell is the whole cost of this pass and it is unavoidable:
      // a shorter one would assert on a batch that was never due.
      log(`running the telemetry viewer pass (dwell ${TELEMETRY_DWELL_MS / 1000}s for two flushes)`);
      let relayView = null;
      let overlaySession = null;
      await runViewer('telemetry', MAX_RESILIENT_RETRIES, {
        telemetryUrl: `http://127.0.0.1:${TM_INGEST_PORT}/v1/ingest`,
        dwellMs: TELEMETRY_DWELL_MS,
        duringDwell: async (page) => {
          relayView = await captureRelayView(opsUrl);
          // Both halves of the §4.13 row, captured while the session is still
          // attached (same reason as the relay view above): the tooltip's full
          // 24-hex id and the eight characters actually on screen.
          overlaySession = {
            full: (await rowTitle(page, 'Session id'))?.trim() ?? null,
            short: (await rowValue(page, 'Session id'))?.trim() ?? null,
          };
        },
      });
      await assertTelemetryPipe({
        readUrl: `http://127.0.0.1:${TM_READ_PORT}`,
        relayView,
        overlaySession,
        id,
      });
      if (opsUrl) await assertRelaySide(opsUrl);
      log('PASS');
      return;
    }

    await runViewer(
      '',
      MAX_VIEWER_RETRIES,
      // The striped external run points GAWK_E2E_ID at a LARGE-fixture
      // broadcast, so the codec pin moves with it (720p = baseline level
      // 3.1) — the same override the tier-1 striped pass carries, missed
      // here on the first cluster dispatch (the tier-2 failure was exactly
      // this line's pin reading the small clip's 42C00D).
      STRIPE_SEED
        ? { stripe: STRIPE_SEED, expectStripe: STRIPE_SEED === 'on', expectedCodec: 'avc1.42C01F' }
        : {},
    );

    // R84 BR4 (docs/88 §8): the browser broadcaster behind uplink outages, in
    // each delivery mode, each watched by a Smoother viewer. Lowest latency is
    // the control: the outages must bite there (gap resyncs), or the Reliable
    // half proves nothing. Tier 1 only: it needs the forwarder in front of the
    // relay this harness owns.
    if (BROWSER_BROADCAST && !EXTERNAL) {
      log('running the uplink-outage passes: Lowest latency (control), then Reliable (R84)');
      const control = await uplinkOutagePass({ certHash, opsUrl, delivery: 'lowest-latency' });
      const reliable = await uplinkOutagePass({ certHash, opsUrl, delivery: 'reliable' });
      const problems = [];
      if (control.pub.uplinkMode !== 'datagram') problems.push(`Lowest latency sent as ${control.pub.uplinkMode}`);
      // The control must bite: the outages froze the Smoother viewer.
      if (control.resyncs <= 0) problems.push('the Smoother viewer never froze on Lowest latency — the control did not bite');
      if (reliable.pub.uplinkMode !== 'carrier' || !(reliable.pub.uplinkCarriersOpened > 0)) {
        problems.push(`Reliable did not engage: uplinkMode ${reliable.pub.uplinkMode}, ${reliable.pub.uplinkCarriersOpened} carriers`);
      }
      if (reliable.completed <= 0) problems.push('no frames completed for the Smoother viewer on Reliable');
      // The milestone's claim: QUIC repairs what the outages took, so the
      // viewer resyncs less than on Lowest latency. Resyncs with no stale tail
      // at the relay are tracked in BUGS.md (below).
      if (reliable.resyncs >= control.resyncs) {
        problems.push(`the Smoother viewer resynced ${reliable.resyncs} times on Reliable, not fewer than Lowest latency's ${control.resyncs}`);
      }
      // Recorded, not asserted: Reliable also resyncs where the relay dropped
      // no stale tail (1 of 3 local runs on main, 2026-11-11; BUGS.md "Reliable
      // browser broadcast: Smoother viewers resync on uplink outages with no
      // stale tail at the relay"). The assertion above is the milestone's claim.
      if (reliable.resyncs > 0 && reliable.stale === 0) {
        log(`note: the Smoother viewer resynced ${reliable.resyncs} times on Reliable with no stale GOP tail at the relay (BUGS.md)`);
      }
      if (reliable.pub.uplinkRecordsShed !== 0) problems.push(`Reliable shed ${reliable.pub.uplinkRecordsShed} records on a link that keeps up`);
      if (problems.length > 0) fail(`uplink-outage assertions failed:\n  - ${problems.join('\n  - ')}`);
    }

    // R19 resilient mode, on the same live broadcast (PRODUCT-1): the only
    // automated exercise of the browser's carrier reader and of the
    // ?delivery=reliable negotiation end to end. Reuses the running relay,
    // publisher and preview — the marginal cost is one browser session.
    //
    // Tier 1 with the fixture publisher only: tier 2's value is the
    // origin/edge split (asserted per pod in cluster-assert.sh), and the
    // browser-broadcast step already spends its budget on the encode funnel.
    if (RESILIENT_VIEWER_PASS) {
      log('running the resilient-mode viewer pass (R19 carrier path)');
      await runViewer('resilient', MAX_RESILIENT_RETRIES, { delivery: 'resilient' });

      // R21 Deep buffer, same broadcast, one more browser session. This pass
      // exists because the freeze that shipped in R21 (docs/26 field finding
      // 1) was catchable by the assertions already here — the mode simply was
      // never run. A mode with no pass is a mode nobody tests.
      log('running the deep-buffer viewer pass (R21 DVR ring)');
      await runViewer('deep', MAX_RESILIENT_RETRIES, { delivery: 'deep', dvrBufferMs: DEEP_BUFFER_CONFIG_MS });

      // R87 (docs/91 SG2): the same, striped. On, not Auto: Auto correctly
      // dials nothing on a clean loopback, and SG4 owns that claim.
      log('running the striped deep-buffer viewer pass (R87, Striping On)');
      await runViewer('deep-striped', MAX_RESILIENT_RETRIES, {
        delivery: 'deep',
        stripe: 'on',
        expectDvrStripe: true,
        // assertDvrFlow checks the grant against it, so the striped pass also
        // proves the legs ask with the configured buffer, not the default.
        dvrBufferMs: DEEP_BUFFER_CONFIG_MS,
      });
    }

    // R29 (docs/34 FP8): the parity pass, behind a link that actually loses
    // packets — the only tier-1 step that does. Two browser sessions on the
    // SAME lossy link so the opt-down control shares conditions with the
    // protected viewer rather than being a separate experiment.
    //
    // This is the browser half of the claim the Go loss test makes with a
    // synthetic client: there, recovery is computed by calling the shared wire
    // codec; here it is the shipped reassembler doing it inside a real worker.
    if (PARITY_VIEWER_PASS) {
      log(`running the parity viewer pass behind a ${PARITY_LOSS_PERCENT}% lossy link (R29)`);
      const link = await startLossyLink(RELAY_PORT, PARITY_LOSS_PERCENT);
      try {
        const lossyUrl = `https://127.0.0.1:${link.port}`;
        await runViewer('parity', MAX_RESILIENT_RETRIES, { relayUrl: lossyUrl, expectParity: true });
        // The control: same link, same loss, parity declined. Proves the
        // relay's per-subscriber filter against a real browser, and gives the
        // "what would this have cost" number in the log beside it.
        await runViewer('parity-off', MAX_RESILIENT_RETRIES, {
          relayUrl: lossyUrl,
          parity: 0,
          expectParity: false,
        });
      } finally {
        link.close();
      }
    }

    // R73 RU8 (docs/75 D11): parity for a reliable viewer, against loss on
    // the PUBLISHER's leg. The R29 pass above loses on the viewer's leg,
    // which a carrier would repair by itself; here the chunks never reach the
    // relay, so retransmission has nothing to resend and the frame comes back
    // only if the relay put the producer's parity on this viewer's carrier and
    // the shipped reassembler, in its worker, repairs from those records.
    if (UPLINK_PARITY_PASS) {
      log(`running the uplink-parity pass: a Smoother viewer, ${PARITY_LOSS_PERCENT}% loss publisher → relay (R73 RU8)`);
      const link = await startLossyLink(RELAY_PORT, 0, { uplink: true });
      const uplinkPubsim = launch('pubsim-uplink', PUBSIM_BIN, [
        '-url', `https://127.0.0.1:${link.port}`,
        '-insecure',
        '-duration', '180s',
      ]);
      try {
        const uplinkId = await waitForLine(
          uplinkPubsim, /GAWK_PUBSIM_ID=([A-Z0-9]{6})/, 20_000, 'the uplink-loss broadcast code');
        // Armed after the handshake, so the loss lands on media: the
        // producer has its RelayCapabilities and is emitting parity by now.
        link.setLoss(PARITY_LOSS_PERCENT);
        log(`pubsim publishing as ${uplinkId} behind a ${PARITY_LOSS_PERCENT}% lossy uplink`);
        await runViewer('uplink-parity', MAX_RESILIENT_RETRIES, {
          id: uplinkId,
          delivery: 'resilient',
          expectParity: true,
        });
      } finally {
        // Disarmed first, so the publisher's goodbye is not what gets lost:
        // its broadcast must read inactive before assertRelaySide, which
        // holds every ACTIVE publisher to zero ingress loss.
        link.setLoss(0);
        if (!uplinkPubsim.exited) uplinkPubsim.child.kill('SIGTERM');
        if (opsUrl) {
          // Up to the relay's 30 s idle timeout and then some: pubsim can exit
          // before its WebTransport close capsule leaves, and then the relay
          // only learns of it when the session idles out.
          await pollFor(
            async () => {
              const st = await (await fetch(`${opsUrl}/statusz`)).json();
              return Object.values(st.broadcasts ?? {}).filter((b) => b.publisherActive).length === 1;
            },
            40_000,
            250,
            'the uplink-loss publisher to leave',
          );
        }
        link.close();
      }
    }

    // R25 (docs/28 NA7): the audio lane, on its own broadcast.
    //
    // A second publisher, launched here rather than beside the first, for two
    // reasons: the video-only broadcast above must stay video-only (that is
    // tier-1's standing no-audio assertion), and a 2-core runner should not
    // carry two publishers for the whole run to serve one pass.
    if (AUDIO_VIEWER_PASS) {
      log('running the audio viewer pass (R25 native audio lane)');
      audioPublisherLive = true;
      const audioPubsim = launch('pubsim-audio', PUBSIM_BIN, [
        '-url', relayUrl,
        '-insecure',
        '-audio',
        '-duration', '180s',
      ]);
      const audioId = await waitForLine(
        audioPubsim, /GAWK_PUBSIM_ID=([A-Z0-9]{6})/, 20_000, 'the audio broadcast code');
      log(`pubsim publishing audio as ${audioId}`);
      await runViewer('audio', MAX_RESILIENT_RETRIES, { id: audioId, expectAudio: true });
    }

    // R30 (docs/35 §12): the striped pass, on its own large-frame broadcast.
    // A third publisher for the same reason audio runs a second: the main
    // broadcast's small deltas are what every other pass is calibrated
    // against, and striping needs deltas past the burst threshold to engage
    // at all. The base pass above doubles as this pass's control in the
    // other direction — stripe-mode 'auto' against small frames must stay
    // unstriped, which its unchanged assertions already prove.
    if (STRIPE_VIEWER_PASS) {
      log('running the striped viewer pass (R30, large-frame fixture)');
      stripePublisherLive = true;
      const stripePubsim = launch('pubsim-large', PUBSIM_BIN, [
        '-url', relayUrl,
        '-insecure',
        '-fixture', 'large',
        '-duration', '180s',
      ]);
      const largeId = await waitForLine(
        stripePubsim, /GAWK_PUBSIM_ID=([A-Z0-9]{6})/, 20_000, 'the large-frame broadcast code');
      log(`pubsim publishing large frames as ${largeId}`);
      await runViewer('striped', MAX_RESILIENT_RETRIES, {
        id: largeId,
        stripe: 'on',
        expectStripe: true,
        // The large fixture's own SPS: 720p lands baseline level 3.1 where
        // the small clip is level 1.3. Pinned exactly, like the default —
        // a regenerated clip that shifts profile/level should fail loudly
        // here, not decode as a surprise.
        expectedCodec: 'avc1.42C01F',
      });
    }

    if (opsUrl) await assertRelaySide(opsUrl, 1 + (audioPublisherLive ? 1 : 0) + (stripePublisherLive ? 1 : 0));
  } finally {
    await publisherBrowser?.close();
  }

  log('PASS');
}

try {
  await main();
} catch (err) {
  console.error(`[e2e] FAIL: ${err.stack ?? err}`);
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  cleanup();
  // Wait for the children to exit before this process does: the next pass in
  // the same job binds the same ports, and a relay drains its open sessions
  // (a 1 s window, longer with several sessions) before it releases UDP 4433.
  // A fixed 500 ms here let the next pass's relay hit "address already in
  // use". vite preview ignores SIGTERM occasionally, so whatever is still up
  // after the bound is killed outright.
  const deadline = Date.now() + 10_000;
  while (children.some((c) => !c.exited) && Date.now() < deadline) await sleep(100);
  for (const { name, child, exited } of children) {
    if (!exited) {
      log(`killing ${name}: still running after SIGTERM`);
      child.kill('SIGKILL');
    }
  }
  await sleep(200);
  process.exit(process.exitCode ?? 0);
}
