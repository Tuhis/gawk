#!/usr/bin/env node
// R100 RB9 (docs/103 §9): Report and Block in the web app, end to end on a
// real relay.
//
//   the relay (-rooms -reports        ←  the web app in headless Chromium,
//              -admin-api-token)          one browser context per person
//   gawk-pubsim -room-new -nick streamer  (the stream in the room)
//   a second relay without -reports    ←  the "off" pass
//
// Nothing is faked on the path: the relay advertises the reports bit on the
// room and /subscribe sessions, the app sends the real RoomCommandReport and
// standalone Report, and the relay resolves, acks and queues them. The
// relay's own views are the witnesses: its report queue
// (/internal/admin/reports, the route gawk-admin pulls) for what was
// reported and by whom, and /statusz for who is subscribed. Every word
// clicked or asserted on a page is the app's own (reportCopy.ts).
//
// The passes, in order (each one's assertion is in the log line it prints):
//
//   1. report a stream  — alice and bob are in the room; alice right-clicks
//                         the streamer's tile, Report stream…, picks a
//                         category, writes a note, Send, and sees the
//                         thank-you with Block streamer and Done
//   2. report a person  — alice opens People, More for bob, Report…, Send,
//                         and sees the thank-you
//   3. the queue        — the relay's /internal/admin/reports holds both
//                         records: the stream (its broadcast, owned by the
//                         streamer) and bob (a person), each with alice's
//                         nickname, the room's code and epoch, and the
//                         categories and note she chose
//   4. block a stream   — bob blocks the streamer's stream from its tile;
//                         his tile goes, and /statusz's subscriber count for
//                         the broadcast drops by one while alice's stays
//   5. standalone       — carol watches the broadcast in the player
//                         (#/view/<id>), reports it from More options, gets
//                         the thank-you, and the queue holds a third record:
//                         the stream, with no room and no reporter nickname
//   6. reports off      — on the relay without -reports, dave's tile menu,
//                         People menu and player menu offer Block but no
//                         Report
//
// Run it (from the repository root):
//
//   mkdir -p e2e/bin
//   (cd gawk-server && go build -o ../e2e/bin/ ./cmd/gawk-server)
//   (cd gawk-server && CGO_ENABLED=0 go build -o ../e2e/bin/gawk-pubsim ./cmd/gawk-pubsim)
//   (cd gawk-app && npm ci && npm run build)
//   (cd e2e && npm ci)
//   node e2e/reports.mjs
//
// Logs and screenshots go to e2e/out/reports/ (GAWK_E2E_OUT_DIR moves it).
// Assertions are flow-shaped, never latency numbers (docs/25 D6).

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const OUT = resolve(HERE, process.env.GAWK_E2E_OUT_DIR ?? join('out', 'reports'));
const APP_DIR = resolve(HERE, process.env.GAWK_E2E_APP_DIR ?? join(REPO, 'gawk-app'));
const SERVER_BIN = resolve(HERE, process.env.GAWK_E2E_SERVER_BIN ?? 'bin/gawk-server');
const PUBSIM_BIN = resolve(HERE, process.env.GAWK_E2E_PUBSIM_BIN ?? 'bin/gawk-pubsim');

const RELAY_PORT = Number(process.env.GAWK_E2E_RELAY_PORT ?? 4845);
const OPS_PORT = Number(process.env.GAWK_E2E_OPS_PORT ?? 2824);
const OFF_RELAY_PORT = Number(process.env.GAWK_E2E_OFF_RELAY_PORT ?? 4846);
const OFF_OPS_PORT = Number(process.env.GAWK_E2E_OFF_OPS_PORT ?? 2825);
const PREVIEW_PORT = Number(process.env.GAWK_E2E_PREVIEW_PORT ?? 4204);
const RELAY_URL = `https://127.0.0.1:${RELAY_PORT}`;
const OFF_RELAY_URL = `https://127.0.0.1:${OFF_RELAY_PORT}`;
const OPS_URL = `http://127.0.0.1:${OPS_PORT}`;
const OFF_OPS_URL = `http://127.0.0.1:${OFF_OPS_PORT}`;
const APP_URL = `http://127.0.0.1:${PREVIEW_PORT}`;
const ADMIN_TOKEN = 'e2e-reports-admin-token';

// The app's own words (gawk-app/src/features/report/reportCopy.ts).
const REPORT_STREAM_LABEL = 'Report stream…';
const BLOCK_STREAM_LABEL = 'Block stream…';
const REPORT_PERSON_LABEL = 'Report…';
const BLOCK_PERSON_LABEL = 'Block…';
const SEND_LABEL = 'Send';
const DONE_LABEL = 'Done';
const BLOCK_CONFIRM_LABEL = 'Block';
const NOTE_LABEL = 'Add a note (optional)';
const STREAM_REPORT_TITLE = 'Report this stream';
const reportTitle = (name) => `Report ${name}`;
const blockLabel = (name) => `Block ${name}`;
const THANKS = /^Thanks\. The operator of .+ will review this\.$/;
const personMenuLabel = (name) => `More for ${name}`;

const STREAMER = 'streamer';
const STREAM_NOTE = 'e2e: the stream report';
const PERSON_NOTE = 'e2e: the person report';
const PLAYER_NOTE = 'e2e: the player report';

const WATCHDOG_MS = 240_000;

const log = (...a) => console.log('[reports]', ...a);
const children = [];
function fail(msg) {
  console.error(`[reports] FAIL: ${msg}`);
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

// A relay on the dev certificate; resolves to its certificate hash.
async function startRelay(name, port, opsPort, extra) {
  const relay = launch(name, SERVER_BIN, [
    '-dev-cert',
    '-addr', `127.0.0.1:${port}`,
    '-metrics-addr', `127.0.0.1:${opsPort}`,
    '-rooms',
    // Every browser here dials from 127.0.0.1, and so does every report:
    // the per-address report limit (20 an hour) is far above this run's.
    '-conn-rate-limit', '100', '-conn-burst-limit', '400',
    ...extra,
  ]);
  const certHash = await pollFor(
    () => relay.buf.match(/cert_hash_hex\W*"?([0-9a-f]{64})/)?.[1],
    15_000,
    100,
    `${name}'s dev cert hash`,
  );
  await waitForHttp(`http://127.0.0.1:${opsPort}/healthz`, 15_000, name);
  return certHash;
}

// A pubsim that mints a room from its broadcast; resolves to {id, code}.
async function startStreamer(name, relayUrl, nick) {
  const p = launch(name, PUBSIM_BIN, ['-url', relayUrl, '-insecure', '-duration', '300s', '-room-new', '-nick', nick]);
  const id = await pollFor(() => p.buf.match(/GAWK_PUBSIM_ID=([A-Z0-9]{6})/)?.[1], 20_000, 100, `${name}'s broadcast ID`);
  const code = await pollFor(() => p.buf.match(/^ROOM ([A-Z0-9]{6}) [0-9a-f]{32}$/m)?.[1], 20_000, 100, `${name}'s room code`);
  return { id, code };
}

// --- the relay's view ---------------------------------------------------

// An admin route on the ops listener, as gawk-admin reads it. Epochs are
// uint64s (a single relay's is random, so usually past 2^53): they are kept
// as the digits they are.
async function admin(path) {
  const rsp = await fetch(`${OPS_URL}${path}`, { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } });
  if (!rsp.ok) fail(`${path} answered ${rsp.status}`);
  return JSON.parse((await rsp.text()).replace(/"(roomEpoch|epoch)":(\d+)/g, '"$1":"$2"'));
}

// The relay's report queue, exactly as gawk-admin pulls it.
const queue = () => admin('/internal/admin/reports');

// The one active broadcast's viewers on /statusz: its primary subscriber
// sessions, one per watching tile or player. A viewer also opens stripe
// legs beside its primary (R30, on by default), which come and go on the
// stripe controller's schedule, so the count is of primaries; `total` is
// the row's whole `subscribers` figure, legs included.
async function viewers(opsUrl) {
  const st = await (await fetch(`${opsUrl}/statusz`)).json();
  const active = Object.values(st.broadcasts ?? {}).filter((b) => b.publisherActive);
  if (active.length !== 1) fail(`${opsUrl}/statusz shows ${active.length} active broadcasts, want 1`);
  const primaries = (active[0].subscriberDetails ?? []).filter((d) => !d.internal && !d.stripeLeg).length;
  return { primaries, total: active[0].subscribers };
}
const subscribers = async (opsUrl) => (await viewers(opsUrl)).primaries;

async function homeRoom(opsUrl) {
  const st = await (await fetch(`${opsUrl}/statusz`)).json();
  const rows = Object.values(st.rooms ?? {}).filter((r) => r.role === 'home' || r.role === undefined);
  return rows.length === 1 ? rows[0] : null;
}

// --- browsers -----------------------------------------------------------

function launchBrowser() {
  return chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
}

// One person: a context of their own (their own blocks and local storage)
// pinned to a relay.
async function newPerson(browser, nick, relay, certHash) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 760 } });
  await context.grantPermissions(['clipboard-write'], { origin: APP_URL });
  await context.addInitScript(
    ({ relay, hash, nick }) => {
      localStorage.setItem('gawk.serverUrl', relay);
      localStorage.setItem('gawk.certHashHex', hash);
      localStorage.setItem('gawk:terms-accepted', 'e2e');
      localStorage.setItem('gawk:nickname', nick);
      localStorage.setItem('gawk:room-mode', 'grid');
      localStorage.removeItem('gawk:room-videos');
      localStorage.removeItem('gawk:room-picks');
      window.__GAWK_CONFIG__ = { requirePublishSecret: false, termsVersion: 'e2e', relayUrl: relay };
    },
    { relay, hash: certHash, nick },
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

const button = (p, name) => p.page.getByRole('button', { name, exact: true });
const menuItem = (p, name) => p.page.getByRole('menuitem', { name, exact: true });

async function visible(locator, timeout, what) {
  try {
    await locator.first().waitFor({ state: 'visible', timeout });
  } catch {
    fail(`not visible: ${what}`);
  }
}

const tile = (p) => p.page.locator('[data-testid="room-tile"]');

// Joins the room and waits for the one tile to decode.
async function joinRoom(p, code) {
  await p.page.goto(`${APP_URL}/#/room/${code}`);
  await pollFor(
    async () => {
      const frames = await tile(p).evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-frames'))));
      return frames.length === 1 && frames[0] > 0;
    },
    45_000,
    500,
    `${p.nick}'s tile to decode`,
  );
}

// The labels of the menu open on the page, then closes it.
async function menuLabels(p) {
  const menu = p.page.getByRole('menu');
  await visible(menu, 5_000, `a menu on ${p.nick}'s page`);
  const labels = (await menu.getByRole('menuitem').allTextContents()).map((s) => s.trim());
  await p.page.keyboard.press('Escape');
  return labels;
}

async function openTileMenu(p) {
  await wake(p);
  await tile(p).first().click({ button: 'right' });
}

async function openPeople(p) {
  await wake(p);
  if (await p.page.getByTestId('room-panel').count()) return;
  await p.page.getByRole('button', { name: /^People and chat/ }).click();
  await visible(p.page.getByTestId('room-panel'), 5_000, `${p.nick}'s People panel`);
}

async function openPersonMenu(p, name) {
  await openPeople(p);
  await wake(p);
  await p.page.getByTestId('room-panel').getByRole('button', { name: personMenuLabel(name), exact: true }).click();
}

// Fills the open Report sheet and sends it; waits for the thank-you.
async function sendReport(p, { title, category, note, blockName }) {
  const sheet = p.page.getByTestId('report-sheet');
  await visible(sheet, 5_000, `${p.nick}'s report sheet`);
  await visible(sheet.getByRole('heading', { name: title, exact: true }), 2_000, `the sheet titled "${title}"`);
  await sheet.getByLabel(category, { exact: true }).check();
  await sheet.getByLabel(NOTE_LABEL).fill(note);
  await sheet.getByRole('button', { name: SEND_LABEL, exact: true }).click();
  await visible(sheet.getByText(THANKS), 10_000, `the thank-you on ${p.nick}'s page`);
  if (blockName) await visible(sheet.getByRole('button', { name: blockLabel(blockName), exact: true }), 2_000, `"${blockLabel(blockName)}" after the report`);
  await visible(sheet.getByRole('button', { name: DONE_LABEL, exact: true }), 2_000, `"${DONE_LABEL}" after the report`);
}

async function closeSheet(p) {
  await p.page.getByTestId('report-sheet').getByRole('button', { name: DONE_LABEL, exact: true }).click();
  await pollFor(async () => (await p.page.getByTestId('report-sheet').count()) === 0, 5_000, 100, `${p.nick}'s sheet to close`);
}

// --- main ---------------------------------------------------------------

async function startPreview() {
  const vite = join(APP_DIR, 'node_modules', '.bin', 'vite');
  if (!existsSync(join(APP_DIR, 'dist', 'index.html'))) fail(`${APP_DIR}/dist missing — run npm run build in ${APP_DIR}`);
  launch('preview', vite, ['preview', '--port', String(PREVIEW_PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: APP_DIR });
  await waitForHttp(APP_URL, 20_000, 'vite preview');
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  for (const bin of [SERVER_BIN, PUBSIM_BIN]) if (!existsSync(bin)) fail(`${bin} not found — see the build steps at the top of this file`);

  const certHash = await startRelay('relay', RELAY_PORT, OPS_PORT, ['-reports', '-admin-api-token', ADMIN_TOKEN]);
  const offHash = await startRelay('relay-off', OFF_RELAY_PORT, OFF_OPS_PORT, []);
  const { id, code } = await startStreamer('pubsim', RELAY_URL, STREAMER);
  const off = await startStreamer('pubsim-off', OFF_RELAY_URL, STREAMER);
  log(`streamer publishing ${id} in room ${code}; on the relay without -reports, ${off.id} in ${off.code}`);
  await startPreview();

  // Two browser processes, the people spread over them.
  const browserA = await launchBrowser();
  const browserB = await launchBrowser();
  try {
    const alice = await newPerson(browserA, 'alice', RELAY_URL, certHash);
    const bob = await newPerson(browserB, 'bob', RELAY_URL, certHash);
    await Promise.all([joinRoom(alice, code), joinRoom(bob, code)]);
    await pollFor(async () => (await homeRoom(OPS_URL))?.participants === 3, 15_000, 250, 'the streamer, alice and bob in the room');
    await pollFor(async () => (await subscribers(OPS_URL)) === 2, 15_000, 250, "alice's and bob's tiles subscribed");

    // ---- 1. alice reports the stream -----------------------------------
    await openTileMenu(alice);
    await visible(menuItem(alice, REPORT_STREAM_LABEL), 5_000, `"${REPORT_STREAM_LABEL}" in alice's tile menu`);
    await menuItem(alice, REPORT_STREAM_LABEL).click();
    await sendReport(alice, { title: STREAM_REPORT_TITLE, category: 'Spam or scam', note: STREAM_NOTE, blockName: STREAMER });
    await shot(alice, '1-alice-stream-thanks');
    await closeSheet(alice);
    log('1 ok: alice reported the stream from its tile and got the thank-you, with Block and Done');

    // ---- 2. alice reports bob ------------------------------------------
    await openPersonMenu(alice, 'bob');
    await visible(menuItem(alice, REPORT_PERSON_LABEL), 5_000, `"${REPORT_PERSON_LABEL}" in alice's menu for bob`);
    await menuItem(alice, REPORT_PERSON_LABEL).click();
    await sendReport(alice, { title: reportTitle('bob'), category: 'Harassment or hate', note: PERSON_NOTE, blockName: 'bob' });
    await shot(alice, '2-alice-person-thanks');
    await closeSheet(alice);
    log('2 ok: alice reported bob from People and got the thank-you');

    // ---- 3. the relay's queue --------------------------------------------
    const roomRow = (await admin('/internal/admin/rooms')).rooms.find((r) => r.code === code.toLowerCase());
    if (!roomRow?.epoch) fail(`/internal/admin/rooms has no epoch for room ${code}: ${JSON.stringify(roomRow)}`);
    const q = await pollFor(async () => {
      const r = await queue();
      return r.reports.length >= 2 ? r : null;
    }, 10_000, 250, 'two records in the relay queue');
    writeFileSync(join(OUT, 'queue-after-room.json'), JSON.stringify(q, null, 2));
    if (q.reports.length !== 2) fail(`the queue holds ${q.reports.length} records, want 2`);
    const [sr, pr] = q.reports;
    const epoch = sr.roomEpoch;
    if (sr.roomEpoch !== roomRow.epoch || pr.roomEpoch !== roomRow.epoch) {
      fail(`room epochs ${sr.roomEpoch} / ${pr.roomEpoch}, want the room's ${roomRow.epoch} (/internal/admin/rooms)`);
    }
    for (const [what, r, want] of [
      ['stream', sr, { targetKind: 'stream', category: 'spam', note: STREAM_NOTE, targetNickname: STREAMER }],
      ['person', pr, { targetKind: 'person', category: 'harassment', note: PERSON_NOTE, targetNickname: 'bob' }],
    ]) {
      for (const [k, v] of Object.entries({ ...want, roomCode: code.toLowerCase(), reporterNickname: 'alice', reporterAddr: '127.0.0.1' })) {
        if (r[k] !== v) fail(`the ${what} record's ${k} is ${JSON.stringify(r[k])}, want ${JSON.stringify(v)}: ${JSON.stringify(r)}`);
      }
    }
    if (JSON.stringify(sr.broadcastIds) !== JSON.stringify([id])) fail(`the stream record names ${JSON.stringify(sr.broadcastIds)}, want [${id}]`);
    if (!(sr.participantId > 0)) fail('the stream record does not name its owner');
    if (!(pr.participantId > 0) || pr.participantId === sr.participantId) fail(`bob's participant ID ${pr.participantId} (the streamer's ${sr.participantId})`);
    if (pr.broadcastIds?.length) fail(`bob broadcasts nothing, yet his record names ${JSON.stringify(pr.broadcastIds)}`);
    log(`3 ok: the relay queued the stream (${id}, owned by ${STREAMER}) and bob, both from alice, in room ${code} epoch ${epoch}`);

    // ---- 4. bob blocks the stream ---------------------------------------
    const before = await viewers(OPS_URL);
    writeFileSync(join(OUT, 'statusz-before-block.json'), await (await fetch(`${OPS_URL}/statusz`)).text());
    if (before.primaries !== 2) fail(`${before.primaries} viewers on /statusz before the block, want alice and bob`);
    await openTileMenu(bob);
    await visible(menuItem(bob, BLOCK_STREAM_LABEL), 5_000, `"${BLOCK_STREAM_LABEL}" in bob's tile menu`);
    await menuItem(bob, BLOCK_STREAM_LABEL).click();
    const blockSheet = bob.page.getByTestId('block-sheet');
    await visible(blockSheet, 5_000, "bob's block sheet");
    await shot(bob, '4-bob-block-confirm');
    await blockSheet.getByRole('button', { name: BLOCK_CONFIRM_LABEL, exact: true }).click();
    await pollFor(async () => (await tile(bob).count()) === 0, 10_000, 200, "the blocked stream's tile to leave bob's page");
    await pollFor(async () => (await subscribers(OPS_URL)) === 1, 15_000, 250, '/statusz to drop bob as a subscriber');
    await sleep(2_000);
    const after = await viewers(OPS_URL);
    writeFileSync(join(OUT, 'statusz-after-block.json'), await (await fetch(`${OPS_URL}/statusz`)).text());
    if (after.primaries !== 1) fail('the subscriber count did not stay at 1 after the block');
    if (!(after.total < before.total)) fail(`/statusz subscribers went ${before.total} → ${after.total} on the block`);
    if ((await tile(alice).count()) !== 1) fail("alice lost her tile when bob blocked the stream");
    if ((await homeRoom(OPS_URL))?.participants !== 3) fail('bob left the room when he blocked a stream');
    await shot(bob, '4-bob-blocked');
    log(`4 ok: bob blocked the stream; his tile went, /statusz dropped him (2 → 1 viewers, ${before.total} → ${after.total} sessions), and he is still in the room`);
    await bob.context.close();

    // ---- 5. carol reports from the player --------------------------------
    const carol = await newPerson(browserB, 'carol', RELAY_URL, certHash);
    await carol.page.goto(`${APP_URL}/#/view/${id}`);
    await pollFor(async () => (await subscribers(OPS_URL)) === 2, 20_000, 250, "carol's player to subscribe");
    await wake(carol);
    await carol.page.getByLabel('More options').click();
    await visible(menuItem(carol, REPORT_STREAM_LABEL), 10_000, `"${REPORT_STREAM_LABEL}" in carol's player menu`);
    await menuItem(carol, REPORT_STREAM_LABEL).click();
    await sendReport(carol, { title: STREAM_REPORT_TITLE, category: 'Violence or gore', note: PLAYER_NOTE });
    await shot(carol, '5-carol-player-thanks');
    const q2 = await pollFor(async () => {
      const r = await queue();
      return r.reports.length >= 3 ? r : null;
    }, 10_000, 250, 'a third record in the relay queue');
    writeFileSync(join(OUT, 'queue-after-player.json'), JSON.stringify(q2, null, 2));
    const cr = q2.reports[2];
    if (cr.targetKind !== 'stream' || cr.category !== 'violence' || cr.note !== PLAYER_NOTE || JSON.stringify(cr.broadcastIds) !== JSON.stringify([id])) {
      fail(`the player's record is ${JSON.stringify(cr)}`);
    }
    if (cr.roomCode || cr.reporterNickname || cr.participantId) fail(`a standalone report carries room fields: ${JSON.stringify(cr)}`);
    log(`5 ok: carol reported ${id} from the player; the queue holds a standalone stream record with no room and no nickname`);
    await carol.context.close();

    // ---- 6. no Report without -reports -------------------------------------
    const dave = await newPerson(browserA, 'dave', OFF_RELAY_URL, offHash);
    await joinRoom(dave, off.code);
    await openTileMenu(dave);
    const tileLabels = await menuLabels(dave);
    if (!tileLabels.includes(BLOCK_STREAM_LABEL) || tileLabels.some((l) => l.startsWith('Report'))) {
      fail(`dave's tile menu on the relay without -reports: ${JSON.stringify(tileLabels)}`);
    }
    await openPersonMenu(dave, STREAMER);
    const personLabels = await menuLabels(dave);
    if (!personLabels.includes(BLOCK_PERSON_LABEL) || personLabels.some((l) => l.startsWith('Report'))) {
      fail(`dave's menu for ${STREAMER} on the relay without -reports: ${JSON.stringify(personLabels)}`);
    }
    await dave.page.goto(`${APP_URL}/#/view/${off.id}`);
    await pollFor(async () => (await subscribers(OFF_OPS_URL)) >= 1, 20_000, 250, "dave's player to subscribe");
    await wake(dave);
    await dave.page.getByLabel('More options').click();
    const playerLabels = await menuLabels(dave);
    if (!playerLabels.includes(BLOCK_STREAM_LABEL) || playerLabels.some((l) => l.startsWith('Report'))) {
      fail(`dave's player menu on the relay without -reports: ${JSON.stringify(playerLabels)}`);
    }
    log('6 ok: on the relay without -reports, the tile, People and player menus offer Block and no Report');
    log('all report passes ok');
  } finally {
    await browserA.close().catch(() => {});
    await browserB.close().catch(() => {});
  }
}

const watchdog = setTimeout(() => {
  console.error(`[reports] watchdog: run exceeded ${WATCHDOG_MS / 1000}s, aborting`);
  for (const c of children) if (!c.exited) c.child.kill('SIGKILL');
  process.exit(1);
}, WATCHDOG_MS);

const started = Date.now();
try {
  await main();
} catch (e) {
  if (!process.exitCode) {
    console.error(e);
    process.exitCode = 1;
  }
} finally {
  clearTimeout(watchdog);
  log(`ran ${Math.round((Date.now() - started) / 1000)} s`);
  for (const c of children) if (!c.exited) c.child.kill('SIGTERM');
  await sleep(500);
  for (const c of children) if (!c.exited) c.child.kill('SIGKILL');
}
