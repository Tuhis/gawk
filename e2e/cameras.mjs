#!/usr/bin/env node
// R89 CM8 (docs/93 §9): cameras in a room, end to end on one relay.
//
//   the relay (-rooms -room-cameras   ←  the web app in headless Chromium,
//              -room-calls)
//                                        each browser on Chromium's fake
//                                        camera and fake screen capture
//
// Nothing is faked on the path: the relay mints real publish and view
// tickets, the browsers capture, encode and publish a camera through the
// production pipeline and watch each other's through the production face
// player. The relay's /statusz is the load-bearing witness wherever a claim
// is about the relay (a camera broadcast exists, has ended, a stream's
// subscriber session is the same one): it is the relay's own view, not the
// page's claim about itself.
//
// The passes, in order (each one's assertion is in the log line it prints):
//
//   1. a room without cameras — created from the broadcaster's Room sheet,
//                               which offers no cameras (docs/95 D18), on
//                               this camera-enabled relay: no Camera button
//                               and no call bar, for its creator and a guest
//   2. camera on and off      — a room with cameras is a call: carol starts
//                               one, alice joins it from her live broadcast's
//                               Room sheet, bob by the link;
//                               alice's camera is seen by bob and carol, and
//                               turning it off removes it and ends its
//                               broadcast at once. On a 900 px window the
//                               lifted call bar overlaps nothing
//   3. the owner leaves       — bob's camera ends with his room session, and
//                               through all of 2 and 3 carol's session on
//                               alice's stream is the same one (no re-dial)
//   4. a viewer that ignores  — gawk-camsim, a raw client: a /subscribe to
//      its removal              bob's camera with no view ticket is refused;
//                               sessions opened with a ticket are closed by
//                               the relay (4000) when their viewer leaves the
//                               room and keeps them open, and the old ticket
//                               is refused afterwards. The camera stays on.
//   5. an operator kill       — a broadcast-ID ban ends bob's camera, his
//                               page says so, and the relay refuses the
//                               camera he asks for again in that room session
//   6. a room removal         — a static camera room is taken out of the
//                               rooms file: its camera ends with it
//   7. an IP ban              — a ban covering the browsers ends carol's
//                               camera
//
// `node cameras.mjs --hold-camera` is the cluster tier's publisher
// (e2e/cameras-assert.sh): against the relay in GAWK_E2E_URL, pinned to
// GAWK_E2E_CERT_HASH, one browser starts a call (a room with cameras),
// turns its camera on, prints `GAWK_CAMERA_ROOM=<code>` and holds it until
// SIGTERM.
//
// Run it (from the repository root):
//
//   mkdir -p e2e/bin
//   (cd gawk-server && go build -o ../e2e/bin/ ./cmd/gawk-server ./cmd/gawk-camsim)
//   (cd gawk-app && npm ci && npm run build)
//   (cd e2e && npm ci)
//   node e2e/cameras.mjs
//
// Logs and screenshots go to e2e/out/cameras/ (GAWK_E2E_OUT_DIR moves it).
// Assertions are flow-shaped (frames arrive, states change), never latency
// numbers (docs/25 Decision 6).

import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const OUT = resolve(HERE, process.env.GAWK_E2E_OUT_DIR ?? join('out', 'cameras'));
const APP_DIR = resolve(HERE, process.env.GAWK_E2E_APP_DIR ?? join(REPO, 'gawk-app'));
const SERVER_BIN = resolve(HERE, process.env.GAWK_E2E_SERVER_BIN ?? 'bin/gawk-server');
const CAMSIM_BIN = resolve(HERE, process.env.GAWK_E2E_CAMSIM_BIN ?? 'bin/gawk-camsim');
// The cluster tier's publisher: no relay of our own.
const HOLD_CAMERA = process.argv.includes('--hold-camera');

const RELAY_PORT = Number(process.env.GAWK_E2E_RELAY_PORT ?? 4833);
const OPS_PORT = Number(process.env.GAWK_E2E_OPS_PORT ?? 2812);
const PREVIEW_PORT = Number(process.env.GAWK_E2E_PREVIEW_PORT ?? 4193);
const RELAY_URL = HOLD_CAMERA ? (process.env.GAWK_E2E_URL ?? 'https://127.0.0.1:4433') : `https://127.0.0.1:${RELAY_PORT}`;
const OPS_URL = `http://127.0.0.1:${OPS_PORT}`;
const APP_URL = `http://127.0.0.1:${PREVIEW_PORT}`;
const ADMIN_TOKEN = 'e2e-cameras-admin-token';
const STATIC_ROOM = 'camse2e';

// The app's own words (gawk-app/src/features/room/camera/cameraCopy.ts and
// BroadcasterScreen): what a person sees is the claim.
const CAMERA_ON = 'Turn camera on';
const CAMERA_OFF = 'Turn camera off';
const MODERATED_TEXT = 'Your camera was turned off by the server operator.';
const REFUSED_TEXT = 'You can’t turn on a camera in this room.';

const WATCHDOG_MS = HOLD_CAMERA ? 900_000 : 300_000;

const log = (...a) => console.log('[cameras]', ...a);
const children = [];
function fail(msg) {
  console.error(`[cameras] FAIL: ${msg}`);
  process.exitCode = 1;
  throw new Error(msg);
}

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
  });
  children.push(entry);
  return entry;
}

async function pollFor(fn, timeoutMs, everyMs, what) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(everyMs);
  }
  fail(`timeout waiting for ${what}${last instanceof Error ? ` (${last.message})` : ''}`);
}

async function waitForHttp(url, timeoutMs, what) {
  await pollFor(async () => (await fetch(url)).ok, timeoutMs, 200, what);
}

function chromePath() {
  const fixed = process.env.GAWK_E2E_CHROME
    ? [process.env.GAWK_E2E_CHROME]
    : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  for (const c of fixed) if (existsSync(c)) return c;
  const cache = join(homedir(), '.cache', 'ms-playwright');
  const dirs = existsSync(cache) ? readdirSync(cache) : [];
  for (const d of dirs.filter((n) => /^chromium-\d+$/.test(n)).sort().reverse()) {
    for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
      const p = join(cache, d, sub);
      if (existsSync(p)) return p;
    }
  }
  fail('no Chromium found; set GAWK_E2E_CHROME');
}

// --- the relay's view ---------------------------------------------------

async function statusz() {
  return (await fetch(`${OPS_URL}/statusz`)).json();
}

// The camera broadcasts the relay holds. A camera never sits out a grace
// (docs/93 D6): one that ended is gone from /statusz, so this list is "the
// cameras that exist", active publisher or not.
async function relayCameras() {
  return Object.values((await statusz()).broadcasts ?? {}).filter((b) => b.kind === 'camera');
}

async function relayRooms() {
  return Object.values((await statusz()).rooms ?? {});
}

// Every primary subscriber session on the room's STREAM (never a camera),
// by its /statusz key: random per session and stable for its life. Stripe
// legs are left out, as run.mjs's rooms pass does: the stripe controller
// adds and replaces them on its own.
async function streamSessionKeys() {
  const streams = Object.values((await statusz()).broadcasts ?? {}).filter((b) => b.kind !== 'camera' && b.publisherActive);
  return streams.flatMap((b) => (b.subscriberDetails ?? []).filter((d) => !d.internal && !d.stripeLeg).map((d) => d.key)).sort();
}

// The raw broadcast ID of the one live camera, as an operator finds it: the
// admin API on the ops listener (/statusz carries the HMAC key only).
async function onlyCameraId() {
  const rsp = await fetch(`${OPS_URL}/internal/admin/broadcasts`, { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } });
  if (!rsp.ok) fail(`the relay admin API answered ${rsp.status}`);
  const cams = ((await rsp.json()).broadcasts ?? []).filter((b) => b.kind === 'camera');
  if (cams.length !== 1) fail(`expected exactly one camera on the admin API, found ${cams.length}`);
  return cams[0].id;
}

// --- browsers -----------------------------------------------------------

// Chromium's fake devices: --use-fake-device-for-media-stream gives
// getUserMedia a generated camera, and --use-fake-ui-for-media-stream
// grants it and answers the getDisplayMedia picker with a generated screen,
// so the broadcaster needs no capture source tab.
function launchBrowser(options = {}) {
  return chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    ...options,
  });
}

async function newParticipant(browser, nick, certHash) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 760 } });
  await context.grantPermissions(['camera', 'clipboard-write'], { origin: APP_URL });
  await context.addInitScript(
    ({ relay, hash, nick }) => {
      localStorage.setItem('gawk.serverUrl', relay);
      localStorage.setItem('gawk.certHashHex', hash);
      localStorage.setItem('gawk:terms-accepted', 'e2e');
      localStorage.setItem('gawk:nickname', nick);
      window.__GAWK_CONFIG__ = { requirePublishSecret: false, termsVersion: 'e2e', relayUrl: relay };
    },
    { relay: RELAY_URL, hash: certHash, nick },
  );
  const page = await context.newPage();
  const consoleLog = join(OUT, `console-${nick}.log`);
  writeFileSync(consoleLog, '');
  page.on('console', (m) => appendFileSync(consoleLog, `[${m.type()}] ${m.text()}\n`));
  page.on('pageerror', (e) => appendFileSync(consoleLog, `[pageerror] ${e}\n`));
  return { nick, context, page };
}

async function shot(p, name) {
  writeFileSync(join(OUT, `${name}.png`), await p.page.screenshot());
}

// The room chrome fades when the pointer rests; any movement brings it back.
let wiggle = 0;
async function wake(p) {
  wiggle = (wiggle + 7) % 40;
  await p.page.mouse.move(400 + wiggle, 300 + wiggle);
  await p.page.mouse.move(420 + wiggle, 310 + wiggle);
}

// On a slow runner the chrome can fade again before the click lands, and
// Playwright's own retries never move the pointer: wake it for each try.
async function press(p, name) {
  const button = p.page.getByRole('button', { name, exact: true });
  for (let i = 0; i < 9; i++) {
    await wake(p);
    try {
      return await button.click({ timeout: 3000 });
    } catch (e) {
      if (e.name !== 'TimeoutError') throw e;
    }
  }
  await wake(p);
  await button.click({ timeout: 3000 });
}

// The faces on the page that play video: each is one person, named by the
// accessible label of what it shows. One's own face is the local track (the
// self view), everyone else's a face player.
async function liveFaces(p) {
  return p.page.evaluate(() =>
    [...document.querySelectorAll('[data-person][data-video="true"]')].map((el) => {
      const remote = el.querySelector('[data-state]');
      return {
        person: el.getAttribute('data-person'),
        state: remote ? remote.getAttribute('data-state') : 'self',
        label: (remote ?? el.querySelector('[aria-label]'))?.getAttribute('aria-label') ?? '',
      };
    }),
  );
}

const seesCameraOf = async (p, who) => (await liveFaces(p)).some((f) => f.state === 'live' && f.label === `${who}’s camera`);
const seesNoCameraOf = async (p, who) => !(await liveFaces(p)).some((f) => f.label.startsWith(`${who}’s camera`));

async function hasCameraUi(p) {
  await wake(p);
  return {
    button: (await p.page.getByRole('button', { name: CAMERA_ON, exact: true }).count()) > 0,
    bar: (await p.page.getByTestId('call-bar').count()) > 0,
  };
}

// The production broadcaster, LIVE on the fake screen capture. Returns its
// broadcast code.
async function goLive(p) {
  await p.page.goto(`${APP_URL}/#/broadcast`);
  // The passes pick their rooms themselves.
  await p.page.getByRole('button', { name: 'Don’t create the room' }).click();
  await p.page.getByRole('button', { name: 'Start a stream' }).click();
  const code = p.page.locator('code').first();
  await pollFor(
    async () => /^[A-Z0-9]{6}$/.test(((await code.textContent().catch(() => '')) ?? '').trim()),
    30_000,
    500,
    `${p.nick}'s broadcast to go live`,
  );
  return (await code.textContent()).trim();
}

// Creates a room from the live broadcaster's Settings and returns its
// code. The sheet offers voice and no cameras (docs/95 D18): a room with
// cameras is a call, started at #/call.
async function createRoom(p, { own }) {
  // An idle stage's controls have faded and take no clicks.
  await wake(p);
  await p.page.getByRole('button', { name: 'Settings', exact: true }).click();
  if ((await p.page.getByRole('checkbox', { name: /camera/i }).count()) > 0) fail('Settings offers a cameras checkbox');
  await p.page.getByRole('button', { name: 'Create a room now' }).click();
  return roomCodeBeside(p, own);
}

// The topbar of a live broadcaster in a room carries two codes: the
// broadcast's and the room's.
function roomCodeBeside(p, own) {
  return pollFor(
    async () => {
      const codes = (await p.page.locator('code').allTextContents()).map((s) => s.trim()).filter((s) => /^[A-Z0-9]{6}$/.test(s));
      return codes.find((c) => c !== own);
    },
    15_000,
    250,
    `${p.nick}'s new room code`,
  );
}

// Starts a call (docs/95 D5): #/call, the start card with the remembered
// name, Start call; the address becomes the room's link on the first room
// state. Returns the room's code.
async function startCall(p) {
  await p.page.goto(`${APP_URL}/#/call`);
  await p.page.getByRole('button', { name: 'Start call', exact: true }).click();
  return pollFor(
    async () => /^#\/room\/([A-Z0-9]{6})/.exec(new URL(p.page.url()).hash)?.[1],
    20_000,
    250,
    `${p.nick}'s call to be minted`,
  );
}

// A live broadcaster joins a room by its code from Settings, which
// attaches the broadcast to it.
async function joinFromBroadcaster(p, code, own) {
  // An idle stage's controls have faded and take no clicks.
  await wake(p);
  await p.page.getByRole('button', { name: 'Settings', exact: true }).click();
  await p.page.getByLabel('Room code or link').fill(code);
  await p.page.getByRole('button', { name: 'Join now', exact: true }).click();
  const got = await roomCodeBeside(p, own);
  if (got !== code) fail(`${p.nick} joined ${got}, not ${code}`);
}

async function joinRoom(p, code) {
  await p.page.goto(`${APP_URL}/#/room/${code}`);
  // A room with cameras opens on the lobby for someone following its link
  // (R91 CL9, docs/95 §5.10); a room without cameras joins as before. A
  // tab that left a call stands on the after-call screen at the same URL,
  // so the goto above is no navigation there and Rejoin is the way back.
  const leave = p.page.getByRole('button', { name: 'Leave', exact: true });
  const lobby = p.page.getByRole('button', { name: 'Join call', exact: true });
  const rejoin = p.page.getByRole('button', { name: 'Rejoin', exact: true });
  await leave.or(lobby).or(rejoin).first().waitFor({ state: 'attached', timeout: 20_000 });
  if (await lobby.count()) await lobby.click();
  else if (await rejoin.count()) await rejoin.click();
  await leave.waitFor({ state: 'attached', timeout: 20_000 });
}

// On a window too narrow for the footer to hold the call bar, the bar sits
// on the band above it. Nothing may be drawn under it or over it there: not
// the streamer's face on a bottom-row tile, not that tile's own controls,
// not a toast. Measured, because no component test has a layout (the first
// real-browser run found all three overlapping, docs/93 CM8).
async function assertLiftedBarIsClear(p) {
  const full = p.page.viewportSize();
  await p.page.setViewportSize({ width: 900, height: 700 });
  try {
    await pollFor(async () => (await p.page.locator('[data-bar="lifted"]').count()) === 1, 5_000, 100, 'the call bar to lift at 900 px');
    await wake(p);
    await p.page.getByRole('button', { name: /^Copy link: Room / }).click();
    await p.page.getByText('Room link copied').waitFor({ state: 'visible', timeout: 5_000 });
    const hits = await p.page.evaluate(() => {
      const box = (el) => el.getBoundingClientRect();
      const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const bar = box(document.querySelector('[data-testid="call-bar"]'));
      const named = [
        ['the footer', document.querySelector('[data-testid="room-footer"]')],
        ['the toast', document.querySelector('[data-testid="call-bar-above"]')],
        ...[...document.querySelectorAll('[data-testid="tile-face"]')].map((el) => ['a streamer’s face', el]),
        ...[...document.querySelectorAll('[data-testid="room-tile"] [class*="tileFoot"]')].map((el) => ['a tile’s controls', el]),
      ];
      const missing = named.filter(([, el]) => !el).map(([name]) => name);
      return { missing, faces: document.querySelectorAll('[data-testid="tile-face"]').length, under: named.filter(([, el]) => el && meet(bar, box(el))).map(([name]) => name) };
    });
    if (hits.missing.length) fail(`lifted call bar: ${hits.missing.join(', ')} not on the page`);
    if (hits.faces !== 1) fail(`lifted call bar: expected the streamer’s face on her tile, found ${hits.faces}`);
    if (hits.under.length) fail(`the lifted call bar overlaps ${hits.under.join(', ')}`);
    await shot(p, '2-lifted-bar');
  } finally {
    await p.page.setViewportSize(full);
  }
}

async function leaveRoom(p) {
  await press(p, 'Leave');
}

// --- main ---------------------------------------------------------------

async function startPreview() {
  const vite = join(APP_DIR, 'node_modules', '.bin', 'vite');
  if (!existsSync(join(APP_DIR, 'dist', 'index.html'))) fail(`${APP_DIR}/dist missing — run npm run build in ${APP_DIR}`);
  launch('preview', vite, ['preview', '--port', String(PREVIEW_PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: APP_DIR });
  await waitForHttp(APP_URL, 20_000, 'vite preview');
}

// The cluster tier's publisher (e2e/cameras-assert.sh): one browser with its
// camera on in a room with cameras, held until SIGTERM.
async function holdCamera() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const certHash = process.env.GAWK_E2E_CERT_HASH ?? fail('--hold-camera needs GAWK_E2E_CERT_HASH');
  await startPreview();
  // SIGTERM is this mode's "stop holding": the page is read once more after
  // it, so the browser must not take the signal as its own.
  const browser = await launchBrowser({ handleSIGTERM: false, handleSIGINT: false });
  try {
    const alice = await newParticipant(browser, 'alice', certHash);
    const room = await startCall(alice);
    await press(alice, CAMERA_ON);
    await alice.page.getByRole('button', { name: CAMERA_OFF, exact: true }).waitFor({ state: 'attached', timeout: 20_000 });
    await pollFor(async () => (await liveFaces(alice)).some((f) => f.state === 'self'), 20_000, 200, 'alice’s own camera to be on');
    await shot(alice, 'hold-camera');
    // The one machine-readable line; the harness scrapes it.
    console.log(`GAWK_CAMERA_ROOM=${room}`);
    await new Promise((done) => {
      process.once('SIGTERM', done);
      process.once('SIGINT', done);
    });
    // What the harness asserts last: the camera outlived a viewer's removal.
    const on = (await alice.page.getByRole('button', { name: CAMERA_OFF, exact: true }).count()) > 0;
    console.log(`GAWK_CAMERA_STILL_ON=${on}`);
  } finally {
    await browser.close().catch(() => {});
  }
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  if (!existsSync(SERVER_BIN)) fail(`${SERVER_BIN} not found — see the build steps at the top of this file`);
  if (!existsSync(CAMSIM_BIN)) fail(`${CAMSIM_BIN} not found — see the build steps at the top of this file`);

  const roomsFile = join(OUT, 'rooms.json');
  writeFileSync(roomsFile, JSON.stringify([{ code: STATIC_ROOM, displayName: 'Cameras e2e', cameras: true }]));
  const bansFile = join(OUT, 'bans.json');
  writeFileSync(bansFile, '[]');

  const relay = launch('relay', SERVER_BIN, [
    '-dev-cert',
    '-addr', `127.0.0.1:${RELAY_PORT}`,
    '-metrics-addr', `127.0.0.1:${OPS_PORT}`,
    '-rooms', '-room-cameras', '-room-calls', '-rooms-file', roomsFile,
    '-moderation-source', `file:${bansFile}`,
    '-admin-api-token', ADMIN_TOKEN,
    // Every browser here dials from 127.0.0.1, and each camera toggle is a
    // publish and, for everyone watching, a subscribe.
    '-conn-rate-limit', '100', '-conn-burst-limit', '400',
  ]);
  const certHash = await pollFor(
    () => relay.buf.match(/cert_hash_hex\W*"?([0-9a-f]{64})/)?.[1],
    15_000,
    100,
    'the dev cert hash',
  );
  await waitForHttp(`${OPS_URL}/healthz`, 15_000, 'the relay');
  await startPreview();

  // One browser per person who captures: Chromium's fake devices are per
  // process, and two browsers is what "two browsers in a room" says.
  const browserA = await launchBrowser();
  const browserB = await launchBrowser();
  try {
    const alice = await newParticipant(browserA, 'alice', certHash);
    const bob = await newParticipant(browserB, 'bob', certHash);
    const carol = await newParticipant(browserB, 'carol', certHash);

    // ---- 1. a room created without cameras -----------------------------
    const streamId = await goLive(alice);
    const plain = await createRoom(alice, { own: streamId });
    await joinRoom(bob, plain);
    await pollFor(async () => (await relayRooms()).some((r) => r.kind === 'dynamic' && r.participants === 2), 15_000, 250, 'both to be in the plain room');
    for (const p of [alice, bob]) {
      const ui = await hasCameraUi(p);
      if (ui.button || ui.bar) fail(`${p.nick} sees camera UI in a room created without cameras (button=${ui.button}, call bar=${ui.bar})`);
    }
    if ((await relayRooms()).some((r) => r.camerasOn && r.kind === 'dynamic')) fail('the relay gave cameras to a room created without them');
    await shot(bob, '1-plain-room');
    log('1 ok: the Room sheet offers no cameras, and its room has no Camera button and no call bar, for its creator and a guest');
    await leaveRoom(bob);
    await leaveRoom(alice);

    // ---- 2. camera on, camera off --------------------------------------
    const room = await startCall(carol);
    await joinFromBroadcaster(alice, room, streamId);
    await joinRoom(bob, room);
    for (const p of [alice, bob, carol]) {
      const ui = await hasCameraUi(p);
      if (!ui.button || !ui.bar) fail(`${p.nick} has no camera UI in a room created with cameras (button=${ui.button}, call bar=${ui.bar})`);
    }
    // Carol's session on alice's stream: the one that must never re-dial.
    const carolStream = await pollFor(
      async () => {
        const keys = await streamSessionKeys();
        return keys.length === 2 ? keys : null;
      },
      20_000,
      250,
      'bob and carol to each hold one session on the stream',
    );
    if ((await relayCameras()).length !== 0) fail('a camera broadcast exists before anyone turned a camera on');

    await press(alice, CAMERA_ON);
    await pollFor(async () => (await seesCameraOf(bob, 'alice')) && (await seesCameraOf(carol, 'alice')), 20_000, 200, 'bob and carol to see alice’s camera');
    await pollFor(
      async () => {
        const cams = await relayCameras();
        return cams.length === 1 && cams[0].publisherActive && cams[0].subscribers === 2;
      },
      10_000,
      250,
      'the relay to carry one camera with two viewers',
    );
    await shot(bob, '2-bob-sees-alice');
    await assertLiftedBarIsClear(carol);
    await press(alice, CAMERA_OFF);
    await pollFor(async () => (await seesNoCameraOf(bob, 'alice')) && (await seesNoCameraOf(carol, 'alice')), 10_000, 200, 'alice’s camera to leave bob’s and carol’s pages');
    await pollFor(async () => (await relayCameras()).length === 0, 5_000, 200, 'the camera broadcast to end at once when turned off');
    log('2 ok: alice’s camera is seen by bob and carol; turning it off removes it and ends its broadcast');

    // ---- 3. the owner leaves; the stream never re-dialled ---------------
    await press(bob, CAMERA_ON);
    await pollFor(async () => (await seesCameraOf(alice, 'bob')) && (await seesCameraOf(carol, 'bob')), 20_000, 200, 'alice and carol to see bob’s camera');
    await pollFor(async () => (await relayCameras()).length === 1, 5_000, 200, 'the relay to carry bob’s camera');
    const withBob = await streamSessionKeys();
    if (JSON.stringify(withBob) !== JSON.stringify(carolStream)) {
      fail(`a stream session changed while cameras went on and off (${carolStream} → ${withBob})`);
    }
    await leaveRoom(bob);
    await pollFor(async () => (await relayCameras()).length === 0, 5_000, 200, 'bob’s camera broadcast to end when he left the room');
    await pollFor(async () => seesNoCameraOf(carol, 'bob'), 10_000, 200, 'bob’s camera to leave carol’s page');
    // Bob's own stream session went with him; carol's is the one left, and it
    // is one of the two that were there before any camera.
    const afterBob = await pollFor(
      async () => {
        const keys = await streamSessionKeys();
        return keys.length === 1 ? keys : null;
      },
      10_000,
      250,
      'only carol’s session to remain on the stream',
    );
    if (!carolStream.includes(afterBob[0])) fail(`carol’s stream session re-dialled (${carolStream} → ${afterBob})`);
    log('3 ok: bob leaving ended his camera broadcast, and carol’s stream session is the one she joined with');

    // ---- 4. a viewer that ignores its removal --------------------------
    await joinRoom(bob, room);
    await press(bob, CAMERA_ON);
    await pollFor(async () => seesCameraOf(carol, 'bob'), 20_000, 200, 'carol to see bob’s camera again');
    // gawk-camsim checks each claim itself and exits 0 only if all held; its
    // step lines are the record.
    const camsim = spawnSync(
      CAMSIM_BIN,
      ['-url', RELAY_URL, '-insecure', '-origin', APP_URL, '-code', room, '-viewers', '4', '-hold', '2s', '-deadline', '20s'],
      { encoding: 'utf8', timeout: 90_000 },
    );
    writeFileSync(join(OUT, 'camsim.log'), `${camsim.stdout ?? ''}${camsim.stderr ?? ''}`);
    if (camsim.status !== 0) fail(`gawk-camsim exited ${camsim.status ?? camsim.signal}: ${(camsim.stderr ?? '').trim()}`);
    const steps = (camsim.stdout ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l).step);
    if (steps.join(',') !== 'joined,noTicket,watching,revoked,redial') fail(`gawk-camsim ran steps ${steps.join(',')}`);
    // Revoking one viewer ends nobody's camera and nobody else's view of it.
    const camsAfter = await relayCameras();
    if (camsAfter.length !== 1 || !camsAfter[0].publisherActive) fail('bob’s camera did not survive another viewer’s removal');
    if (!(await seesCameraOf(carol, 'bob'))) fail('carol lost bob’s camera when another viewer was removed');
    log('4 ok: no view ticket is refused; a viewer who left and kept watching had its sessions closed (4000) and its old ticket refused; the camera stayed on');

    // ---- 5. an operator kill -------------------------------------------
    const killed = await onlyCameraId();
    writeFileSync(bansFile, JSON.stringify([{ target: { type: 'broadcastId', value: killed }, reason: 'e2e kill' }]));
    await pollFor(async () => (await relayCameras()).length === 0, 15_000, 200, 'the killed camera to leave the relay');
    await pollFor(async () => seesNoCameraOf(carol, 'bob'), 10_000, 200, 'the killed camera to leave carol’s page');
    await bob.page.getByText(MODERATED_TEXT).waitFor({ state: 'visible', timeout: 10_000 });
    await shot(bob, '5-bob-killed');
    // It does not come back in this room session. The app starts no new
    // camera by itself; the first press only dismisses the notice, and the
    // relay refuses the camera the second press asks for.
    await sleep(3_000);
    if ((await relayCameras()).length !== 0) fail('the killed camera came back by itself');
    await press(bob, CAMERA_ON);
    await press(bob, CAMERA_ON);
    await bob.page.getByText(REFUSED_TEXT).waitFor({ state: 'visible', timeout: 10_000 });
    if ((await relayCameras()).length !== 0) fail('a killed camera came back when its owner pressed Camera again');
    if (!(await seesNoCameraOf(carol, 'bob'))) fail('carol sees bob’s camera again after the kill');
    await shot(bob, '5-bob-refused');
    writeFileSync(bansFile, '[]');
    const afterKill = await streamSessionKeys();
    if (!afterKill.includes(afterBob[0])) fail(`carol’s stream session re-dialled around the kill (${afterBob} → ${afterKill})`);
    log('5 ok: an operator kill ended bob’s camera, his page says so, and Camera brings nothing back in that room session');

    // ---- 6. a room removal ---------------------------------------------
    const dave = await newParticipant(browserB, 'dave', certHash);
    const erin = await newParticipant(browserA, 'erin', certHash);
    await joinRoom(dave, STATIC_ROOM);
    await joinRoom(erin, STATIC_ROOM);
    await press(dave, CAMERA_ON);
    await pollFor(async () => seesCameraOf(erin, 'dave'), 20_000, 200, 'erin to see dave’s camera in the static room');
    await shot(erin, '6-static-room');
    writeFileSync(roomsFile, '[]');
    await pollFor(async () => (await relayCameras()).length === 0, 20_000, 250, 'the camera to end with its room');
    await pollFor(async () => (await liveFaces(erin)).length === 0, 10_000, 200, 'the camera to leave erin’s page');
    log('6 ok: removing the room ended the camera in it');
    await dave.context.close();
    await erin.context.close();

    // ---- 7. an IP ban --------------------------------------------------
    await press(carol, CAMERA_ON);
    await pollFor(async () => seesCameraOf(alice, 'carol'), 20_000, 200, 'alice to see carol’s camera');
    writeFileSync(bansFile, JSON.stringify([{ target: { type: 'ip', value: '127.0.0.0/8' }, reason: 'e2e ban' }]));
    await pollFor(async () => (await relayCameras()).length === 0, 15_000, 200, 'the banned camera to leave the relay');
    await carol.page.getByText(MODERATED_TEXT).waitFor({ state: 'visible', timeout: 10_000 });
    await shot(carol, '7-carol-banned');
    log('7 ok: an IP ban ended carol’s camera');
    log('all camera passes ok');
  } finally {
    await browserA.close().catch(() => {});
    await browserB.close().catch(() => {});
  }
}

const watchdog = setTimeout(() => {
  console.error(`[cameras] watchdog: run exceeded ${WATCHDOG_MS / 1000}s, aborting`);
  for (const c of children) if (!c.exited) c.child.kill('SIGKILL');
  process.exit(1);
}, WATCHDOG_MS);

try {
  await (HOLD_CAMERA ? holdCamera() : main());
} catch (e) {
  if (!process.exitCode) {
    console.error(e);
    process.exitCode = 1;
  }
} finally {
  clearTimeout(watchdog);
  for (const c of children) if (!c.exited) c.child.kill('SIGTERM');
  await sleep(500);
  for (const c of children) if (!c.exited) c.child.kill('SIGKILL');
}
