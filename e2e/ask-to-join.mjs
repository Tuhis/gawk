#!/usr/bin/env node
// R97 AJ9 (docs/100 §9): Ask to join, end to end on a real relay.
//
//   the relay (-rooms -room-cameras    ←  the web app in headless Chromium,
//              -room-calls -rooms-file      one browser context per person
//              -room-empty-grace 2s)
//
// Nothing is faked on the path: the relay mints the call, the passes and the
// knock records, and the browsers peek, knock, answer and join through the
// production app. The relay's /statusz is the witness wherever a claim is
// about the relay (who is a participant, how many knock): it is the relay's
// own view, not the page's claim about itself. Every word asserted on a
// page is the app's own (lobbyCopy.ts, roomCopy.ts).
//
// The passes, in order (each one's assertion is in the log line it prints):
//
//   1. let in            — alice starts a call with "Ask before people join"
//                          ticked; the invite card says the call asks. bob
//                          opens the link: the lobby has the count and no
//                          name, and Ask to join is disabled until he has a
//                          name. He asks; alice sees "bob wants to join" and
//                          lets him in; bob is in the call (the relay's roster,
//                          alice's People) listening, with no getUserMedia,
//                          and his reload rejoins on the pass without asking
//   2. remove            — alice removes bob (row menu, Remove from call,
//                          confirm); bob sees "You were removed from the
//                          call", the relay drops him, his reload is the
//                          lobby asking, and his knock reaches alice again
//   3. decline           — carol knocks and alice declines: carol sees "You
//                          weren't let in" and is in no roster. Run after 2
//                          because every browser here is 127.0.0.1, and a
//                          decline holds that address off the room for 30 s
//                          (D9)
//   4. an older relay    — only with GAWK_E2E_OLD_SERVER_BIN (a gawk-server
//                          built before R97): the box ticked, the invite card
//                          says "This server doesn't support Ask to join.
//                          Anyone with the link can join."
//   5. a static room     — a -rooms-file room with cameras, an attach secret
//                          and askToJoin: dave walks in on the secret, erin
//                          (the code only) knocks and dave lets her in; both
//                          leave; after the open period (grace 2 s + the 15 s
//                          lease) erin's stored pass is refused, her reload is
//                          the lobby, and she asks again
//
// Run it (from the repository root):
//
//   mkdir -p e2e/bin
//   (cd gawk-server && go build -o ../e2e/bin/ ./cmd/gawk-server)
//   (cd gawk-app && npm ci && npm run build)
//   (cd e2e && npm ci)
//   node e2e/ask-to-join.mjs
//
// For pass 4, build the relay from a commit before R97 and point
// GAWK_E2E_OLD_SERVER_BIN at it, e.g.:
//
//   git worktree add /tmp/gawk-old <pre-R97 commit>
//   (cd /tmp/gawk-old/gawk-server && go build -o /tmp/gawk-server-old ./cmd/gawk-server)
//   GAWK_E2E_OLD_SERVER_BIN=/tmp/gawk-server-old node e2e/ask-to-join.mjs
//
// Logs and screenshots go to e2e/out/ask-to-join/ (GAWK_E2E_OUT_DIR moves
// it). Assertions are flow-shaped, never latency numbers (docs/25 D6).

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const OUT = resolve(HERE, process.env.GAWK_E2E_OUT_DIR ?? join('out', 'ask-to-join'));
const APP_DIR = resolve(HERE, process.env.GAWK_E2E_APP_DIR ?? join(REPO, 'gawk-app'));
const SERVER_BIN = resolve(HERE, process.env.GAWK_E2E_SERVER_BIN ?? 'bin/gawk-server');
const OLD_SERVER_BIN = process.env.GAWK_E2E_OLD_SERVER_BIN ? resolve(process.env.GAWK_E2E_OLD_SERVER_BIN) : null;

const RELAY_PORT = Number(process.env.GAWK_E2E_RELAY_PORT ?? 4843);
const OPS_PORT = Number(process.env.GAWK_E2E_OPS_PORT ?? 2822);
const OLD_RELAY_PORT = Number(process.env.GAWK_E2E_OLD_RELAY_PORT ?? 4844);
const OLD_OPS_PORT = Number(process.env.GAWK_E2E_OLD_OPS_PORT ?? 2823);
const PREVIEW_PORT = Number(process.env.GAWK_E2E_PREVIEW_PORT ?? 4203);
const RELAY_URL = `https://127.0.0.1:${RELAY_PORT}`;
const OLD_RELAY_URL = `https://127.0.0.1:${OLD_RELAY_PORT}`;
const OPS_URL = `http://127.0.0.1:${OPS_PORT}`;
const APP_URL = `http://127.0.0.1:${PREVIEW_PORT}`;

// The static room (pass 5). The open period ends when the room has been
// empty for -room-empty-grace plus the room lease's 15 s (docs/100 D26).
const STATIC_ROOM = 'askse2e';
const STATIC_SECRET = 'e2e-ask-attach-secret';
const EMPTY_GRACE_S = 2;
const LEASE_S = 15;

// The app's own words (gawk-app/src/features/room/lobby/lobbyCopy.ts and
// roomCopy.ts): what a person sees is the claim.
const START_ASK_LABEL = 'Ask before people join';
const START_LABEL = 'Start call';
const LOBBY_ASK_LABEL = 'Ask to join';
const LOBBY_ASK_LINE = 'Someone in the call lets you in.';
const LOBBY_JOIN_LABEL = 'Join call';
const KNOCK_WAITING_TITLE = 'Asking to be let in…';
const KNOCK_DECLINED_TITLE = "You weren't let in";
const KNOCK_NOBODY_TITLE = 'Nobody is in the call yet';
const REMOVED_TITLE = 'You were removed from the call';
const LET_IN_LABEL = 'Let in';
const DECLINE_LABEL = 'Decline';
const REMOVE_LABEL = 'Remove from call';
const REMOVE_CONFIRM_LABEL = 'Remove';
const INVITE_ASK_ON = 'People with the link ask to join. Anyone in the call can let them in.';
const INVITE_ASK_UNSUPPORTED = "This server doesn't support Ask to join. Anyone with the link can join.";
const knockWantsToJoin = (name) => `${name} wants to join`;
const personMenuLabel = (name) => `More for ${name}`;
const whoIsHereCount = (n) => (n <= 0 ? 'Nobody is here yet.' : n === 1 ? '1 person is here' : `${n} people are here`);

const WATCHDOG_MS = 300_000;

const log = (...a) => console.log('[ask-to-join]', ...a);
const children = [];
function fail(msg) {
  console.error(`[ask-to-join] FAIL: ${msg}`);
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
async function startRelay(name, bin, port, opsPort, extra) {
  const relay = launch(name, bin, [
    '-dev-cert',
    '-addr', `127.0.0.1:${port}`,
    '-metrics-addr', `127.0.0.1:${opsPort}`,
    '-rooms', '-room-cameras', '-room-calls',
    // Every browser here dials from 127.0.0.1.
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

// --- the relay's view ---------------------------------------------------

async function relayRooms() {
  const s = await (await fetch(`${OPS_URL}/statusz`)).json();
  return Object.values(s.rooms ?? {}).filter((r) => r.role === 'home');
}

// The home row of the one room of a kind (a call is the only dynamic room
// alive at a time here; the static room is the only static one).
async function roomRow(kind) {
  const rows = (await relayRooms()).filter((r) => r.kind === kind);
  return rows.length === 1 ? rows[0] : null;
}

async function waitRoom(kind, pred, what, timeoutMs = 15_000) {
  return pollFor(async () => {
    const r = await roomRow(kind);
    return r && pred(r) ? r : null;
  }, timeoutMs, 200, what);
}

// --- browsers -----------------------------------------------------------

function launchBrowser() {
  return chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
}

// One person: a context of their own (their own session and local storage)
// pinned to a relay. Every getUserMedia call is counted on window.__gum, so
// "joined listening" can be checked as "never asked for a microphone".
async function newPerson(browser, nick, relay, certHash) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 760 } });
  await context.grantPermissions(['clipboard-write'], { origin: APP_URL });
  await context.addInitScript(
    ({ relay, hash, nick }) => {
      localStorage.setItem('gawk.serverUrl', relay);
      localStorage.setItem('gawk.certHashHex', hash);
      localStorage.setItem('gawk:terms-accepted', 'e2e');
      localStorage.setItem('gawk:nickname', nick);
      window.__GAWK_CONFIG__ = { requirePublishSecret: false, termsVersion: 'e2e', relayUrl: relay, startCalls: true, askToJoin: true };
      window.__gum = 0;
      const md = navigator.mediaDevices;
      if (md && md.getUserMedia) {
        const real = md.getUserMedia.bind(md);
        md.getUserMedia = (...a) => {
          window.__gum += 1;
          return real(...a);
        };
      }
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
const text = (p, s) => p.page.getByText(s, { exact: true });

async function visible(locator, timeout, what) {
  try {
    await locator.first().waitFor({ state: 'visible', timeout });
  } catch {
    fail(`not visible: ${what}`);
  }
}

// In the call: the room view's Leave is up.
async function waitInCall(p, timeout = 20_000) {
  await wake(p);
  await visible(button(p, 'Leave'), timeout, `${p.nick} in the call (Leave)`);
}

const inCall = async (p) => (await button(p, 'Leave').count()) > 0;
const gumCalls = (p) => p.page.evaluate(() => window.__gum);

// Starts a call from the start card, the Ask box ticked or not. Returns the
// room's code once the address is the room's link.
async function startCall(p, { ask }) {
  await p.page.goto(`${APP_URL}/#/call`);
  const box = p.page.getByTestId('ask-box').locator('input[type="checkbox"]');
  await visible(box, 15_000, `the "${START_ASK_LABEL}" box on ${p.nick}'s start card`);
  if (!(await p.page.getByText(START_ASK_LABEL, { exact: true }).count())) fail(`the box is not labelled "${START_ASK_LABEL}"`);
  await box.setChecked(ask);
  await button(p, START_LABEL).click();
  return pollFor(
    async () => /^#\/room\/([A-Z0-9]{6})/.exec(new URL(p.page.url()).hash)?.[1],
    20_000,
    250,
    `${p.nick}'s call to be minted`,
  );
}

async function inviteAskLine(p) {
  const el = p.page.getByTestId('invite-ask');
  await visible(el, 15_000, `the invite card's Ask to join line on ${p.nick}'s page`);
  return (await el.textContent()).trim();
}

// Opens a room link and waits for the lobby of a call that asks: the count
// only, the ask line and Ask to join.
async function openAskingLobby(p, code, { count } = {}) {
  await p.page.goto(`${APP_URL}/#/room/${code}`);
  await waitAskingLobby(p, { count });
}

async function waitAskingLobby(p, { count } = {}) {
  await visible(p.page.getByTestId('call-lobby'), 20_000, `${p.nick}'s lobby`);
  await visible(button(p, LOBBY_ASK_LABEL), 10_000, `${p.nick}'s "${LOBBY_ASK_LABEL}" button`);
  await visible(text(p, LOBBY_ASK_LINE), 5_000, `${p.nick}'s lobby line "${LOBBY_ASK_LINE}"`);
  if (await button(p, LOBBY_JOIN_LABEL).count()) fail(`${p.nick}'s lobby of a call that asks offers "${LOBBY_JOIN_LABEL}"`);
  if (count !== undefined) await visible(text(p, whoIsHereCount(count)), 10_000, `${p.nick}'s count line "${whoIsHereCount(count)}"`);
}

// Asks to join under the name in the field and waits for the waiting page.
async function ask(p) {
  await button(p, LOBBY_ASK_LABEL).click();
  await visible(text(p, KNOCK_WAITING_TITLE).or(text(p, KNOCK_NOBODY_TITLE)), 10_000, `${p.nick}'s waiting page`);
}

// The prompt on an insider's page for one knock, by name.
function prompt(p, name) {
  return p.page.locator(`[data-testid="knock-prompt"][aria-label="${knockWantsToJoin(name)}"]`);
}

async function openPeople(p) {
  await wake(p);
  if (await p.page.getByTestId('room-panel').count()) return;
  await p.page.getByRole('button', { name: /^People and chat/ }).click();
  await visible(p.page.getByTestId('room-panel'), 5_000, `${p.nick}'s People panel`);
}

async function closePeople(p) {
  if (!(await p.page.getByTestId('room-panel').count())) return;
  await wake(p);
  await p.page.getByRole('button', { name: /^Hide people and chat/ }).click();
}

async function peopleRows(p) {
  return (await p.page.getByTestId('person-row').allTextContents()).map((s) => s.trim());
}

async function leave(p) {
  await wake(p);
  await button(p, 'Leave').click();
  await pollFor(async () => !(await inCall(p)), 10_000, 200, `${p.nick} to leave`);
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
  if (!existsSync(SERVER_BIN)) fail(`${SERVER_BIN} not found — see the build steps at the top of this file`);
  if (OLD_SERVER_BIN && !existsSync(OLD_SERVER_BIN)) fail(`GAWK_E2E_OLD_SERVER_BIN=${OLD_SERVER_BIN} not found`);

  const roomsFile = join(OUT, 'rooms.json');
  writeFileSync(
    roomsFile,
    JSON.stringify([{ code: STATIC_ROOM, displayName: 'Ask e2e', cameras: true, askToJoin: true, attachSecret: STATIC_SECRET }]),
  );
  const certHash = await startRelay('relay', SERVER_BIN, RELAY_PORT, OPS_PORT, [
    '-rooms-file', roomsFile,
    '-room-empty-grace', `${EMPTY_GRACE_S}s`,
  ]);
  await startPreview();

  // Two browser processes, the people spread over them; each person has a
  // context of their own, so each is a stranger to the others' storage.
  const browserA = await launchBrowser();
  const browserB = await launchBrowser();
  try {
    const alice = await newPerson(browserA, 'alice', RELAY_URL, certHash);
    const bob = await newPerson(browserB, 'bob', RELAY_URL, certHash);

    // ---- 1. a call that asks; bob asks and is let in -------------------
    const code = await startCall(alice, { ask: true });
    await waitInCall(alice);
    const aliceLine = await inviteAskLine(alice);
    if (aliceLine !== INVITE_ASK_ON) fail(`alice's invite card says "${aliceLine}", not "${INVITE_ASK_ON}"`);
    await waitRoom('dynamic', (r) => r.askToJoin && r.participants === 1, 'the relay to hold one call that asks, alice in it');
    await shot(alice, '1-alice-invite');

    await openAskingLobby(bob, code, { count: 1 });
    // Count only (OD5): the lobby never names who is inside.
    const lobbyText = await bob.page.getByTestId('call-lobby').innerText();
    if (/alice/i.test(lobbyText)) fail('the lobby of a call that asks names alice');
    // A name is needed to ask (OD6).
    const field = bob.page.getByTestId('call-lobby').locator('input:not([type="checkbox"])').first();
    await field.fill('');
    if (!(await button(bob, LOBBY_ASK_LABEL).isDisabled())) fail(`"${LOBBY_ASK_LABEL}" is enabled with an empty name`);
    await field.fill('bob');
    if (await button(bob, LOBBY_ASK_LABEL).isDisabled()) fail(`"${LOBBY_ASK_LABEL}" stays disabled with a name`);
    await shot(bob, '1-bob-lobby');
    await ask(bob);
    await waitRoom('dynamic', (r) => r.knocks === 1 && r.participants === 1, 'the relay to hold bob as a knock, not a participant');
    await shot(bob, '1-bob-waiting');

    await wake(alice);
    await visible(prompt(alice, 'bob'), 5_000, `"${knockWantsToJoin('bob')}" on alice's page`);
    await shot(alice, '1-alice-prompt');
    await prompt(alice, 'bob').getByRole('button', { name: LET_IN_LABEL, exact: true }).click();
    await waitInCall(bob);
    await waitRoom('dynamic', (r) => r.participants === 2 && !r.knocks, 'the relay to hold alice and bob, nobody knocking');
    await openPeople(alice);
    await pollFor(async () => (await peopleRows(alice)).some((t) => t.startsWith('bob')), 5_000, 200, 'bob in alice’s People');
    await closePeople(alice);
    if ((await gumCalls(bob)) !== 0) fail(`bob's page asked for getUserMedia ${await gumCalls(bob)} time(s) on being let in`);
    if ((await prompt(alice, 'bob').count()) !== 0) fail('alice still sees bob’s prompt after letting him in');
    await shot(bob, '1-bob-in-call');
    // A reload of a let-in tab rejoins on its pass, without the lobby.
    await bob.page.reload();
    await waitInCall(bob);
    if (await bob.page.getByTestId('call-lobby').count()) fail('bob’s reload went through the lobby');
    await waitRoom('dynamic', (r) => r.participants === 2, 'bob back in the call after his reload');
    if ((await gumCalls(bob)) !== 0) fail('bob’s reload asked for getUserMedia');
    log('1 ok: a call started with the box ticked asks; bob saw the count only, asked, alice let him in, and he is in the call listening (no getUserMedia); his reload rejoined on the pass');

    // ---- 2. alice removes bob; his reload asks again --------------------
    await openPeople(alice);
    await wake(alice);
    await alice.page.getByRole('button', { name: personMenuLabel('bob'), exact: true }).click();
    const removeItem = alice.page.getByRole('menuitem', { name: new RegExp(`^${REMOVE_LABEL}`) });
    // On screen, not merely in the DOM: a menu left inside the panel's glass
    // was placed off the window and clipped, and the click below then
    // scrolled the panel to reach it, which closed the menu under it.
    await visible(removeItem, 5_000, 'the Remove item');
    const box = await removeItem.boundingBox();
    const vp = alice.page.viewportSize();
    if (!box || !vp || box.x < 0 || box.y < 0 || box.x + box.width > vp.width || box.y + box.height > vp.height) {
      fail(`the Remove item is off screen: ${JSON.stringify(box)} in ${JSON.stringify(vp)}`);
    }
    await removeItem.click();
    const confirm = alice.page.getByTestId('remove-confirm');
    await visible(confirm, 5_000, 'the Remove confirm');
    await shot(alice, '2-alice-confirm');
    await confirm.getByRole('button', { name: REMOVE_CONFIRM_LABEL, exact: true }).click();
    await visible(text(bob, REMOVED_TITLE), 10_000, `"${REMOVED_TITLE}" on bob's page`);
    await shot(bob, '2-bob-removed');
    await waitRoom('dynamic', (r) => r.participants === 1, 'the relay to drop bob');
    await pollFor(async () => !(await peopleRows(alice)).some((t) => t.startsWith('bob')), 5_000, 200, 'bob to leave alice’s People');
    await closePeople(alice);
    await bob.page.reload();
    await waitAskingLobby(bob, { count: 1 });
    if (await inCall(bob)) fail('bob is in the call after his reload');
    await shot(bob, '2-bob-reload-lobby');
    await ask(bob);
    await wake(alice);
    await visible(prompt(alice, 'bob'), 5_000, `"${knockWantsToJoin('bob')}" on alice's page after the removal`);
    await waitRoom('dynamic', (r) => r.knocks === 1 && r.participants === 1, 'bob as a knock again');
    // He cancels: the queue is empty again for pass 3.
    await button(bob, 'Cancel').click();
    await waitRoom('dynamic', (r) => !r.knocks, 'bob’s cancelled knock to leave the queue');
    await pollFor(async () => (await prompt(alice, 'bob').count()) === 0, 5_000, 200, 'bob’s prompt to leave alice’s page');
    log('2 ok: alice removed bob; he saw the removed card, the relay dropped him, his reload is the lobby asking, and his knock reached alice again');
    await bob.context.close();

    // ---- 3. carol knocks; alice declines --------------------------------
    const carol = await newPerson(browserB, 'carol', RELAY_URL, certHash);
    await openAskingLobby(carol, code, { count: 1 });
    await ask(carol);
    await wake(alice);
    await visible(prompt(alice, 'carol'), 5_000, `"${knockWantsToJoin('carol')}" on alice's page`);
    await prompt(alice, 'carol').getByRole('button', { name: DECLINE_LABEL, exact: true }).click();
    await visible(text(carol, KNOCK_DECLINED_TITLE), 10_000, `"${KNOCK_DECLINED_TITLE}" on carol's page`);
    await shot(carol, '3-carol-declined');
    await waitRoom('dynamic', (r) => r.participants === 1 && !r.knocks, 'carol in no roster and no queue');
    if (await inCall(carol)) fail('carol is in the call after a decline');
    if ((await gumCalls(carol)) !== 0) fail('carol’s page asked for getUserMedia');
    log(`3 ok: carol knocked, alice declined, carol sees "${KNOCK_DECLINED_TITLE}" and is in no roster`);
    await carol.context.close();
    await leave(alice);
    await alice.context.close();
    // The call ends a grace after its last person left.
    await pollFor(async () => (await roomRow('dynamic')) === null, 15_000, 250, 'the call to end once alice left');

    // ---- 4. an older relay -----------------------------------------------
    if (OLD_SERVER_BIN) {
      const oldHash = await startRelay('relay-old', OLD_SERVER_BIN, OLD_RELAY_PORT, OLD_OPS_PORT, []);
      const frank = await newPerson(browserA, 'frank', OLD_RELAY_URL, oldHash);
      await startCall(frank, { ask: true });
      await waitInCall(frank);
      const line = await inviteAskLine(frank);
      if (line !== INVITE_ASK_UNSUPPORTED) fail(`on the older relay the invite card says "${line}", not "${INVITE_ASK_UNSUPPORTED}"`);
      await shot(frank, '4-old-relay-invite');
      log(`4 ok: on the relay built before R97, the box ticked, the invite card says "${INVITE_ASK_UNSUPPORTED}"`);
      await frank.context.close();
    } else {
      log('4 skipped: set GAWK_E2E_OLD_SERVER_BIN to a gawk-server built before R97');
    }

    // ---- 5. a static room that asks ---------------------------------------
    const dave = await newPerson(browserA, 'dave', RELAY_URL, certHash);
    const erin = await newPerson(browserB, 'erin', RELAY_URL, certHash);
    // The attach secret walks in (D26): the link's one-shot grant.
    await dave.page.goto(`${APP_URL}/#/room/${STATIC_ROOM}?rt=a:${encodeURIComponent(STATIC_SECRET)}`);
    await waitInCall(dave);
    if (await dave.page.getByTestId('call-lobby').count()) fail('the attach secret went through the lobby');
    await waitRoom('static', (r) => r.askToJoin && r.participants === 1, 'the relay to hold the static room asking, dave in it');

    await openAskingLobby(erin, STATIC_ROOM, { count: 1 });
    await ask(erin);
    await wake(dave);
    await visible(prompt(dave, 'erin'), 5_000, `"${knockWantsToJoin('erin')}" on dave's page`);
    await prompt(dave, 'erin').getByRole('button', { name: LET_IN_LABEL, exact: true }).click();
    await waitInCall(erin);
    await waitRoom('static', (r) => r.participants === 2, 'dave and erin in the static room');
    const pass = await erin.page.evaluate(
      (code) => sessionStorage.getItem(`gawk:room-grant:${code.toLowerCase()}`),
      STATIC_ROOM,
    );
    if (!pass || !JSON.parse(pass).passHex) fail(`erin holds no pass after being let in (${pass})`);
    await shot(erin, '5-erin-in');

    await leave(erin);
    await leave(dave);
    const emptyAt = Date.now();
    await waitRoom('static', (r) => r.participants === 0, 'the static room to be empty');
    // The open period ends grace + lease after the room was last occupied.
    const due = emptyAt + (EMPTY_GRACE_S + LEASE_S + 4) * 1000;
    log(`5: the room is empty; waiting ${Math.round((due - Date.now()) / 1000)} s for the open period to end`);
    await sleep(due - Date.now());
    // Erin's tab still holds her pass; her reload presents it.
    const still = await erin.page.evaluate(
      (code) => sessionStorage.getItem(`gawk:room-grant:${code.toLowerCase()}`),
      STATIC_ROOM,
    );
    if (still !== pass) fail('erin’s tab lost its pass before the reload');
    await erin.page.reload();
    try {
      await waitAskingLobby(erin, { count: 0 });
    } catch (e) {
      // Say what the tab shows, and whether either way out of it (Retry,
      // the room's plain link) reaches the lobby.
      const bodyOf = async () => (await erin.page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
      await shot(erin, '5-erin-reload-FAIL');
      const afterReload = await bodyOf();
      if (await button(erin, 'Retry').count()) {
        await button(erin, 'Retry').click();
        await sleep(3_000);
      }
      const afterRetry = await bodyOf();
      await erin.page.goto(`${APP_URL}/#/room/${STATIC_ROOM}`);
      await erin.page.reload();
      await sleep(3_000);
      await shot(erin, '5-erin-plain-link-FAIL');
      const afterLink = await bodyOf();
      fail(
        `${e.message}; erin's page after the reload: "${afterReload}"; after Retry: "${afterRetry}"; ` +
          `after opening #/room/${STATIC_ROOM} in the same tab: "${afterLink}"`,
      );
    }
    await waitRoom('static', (r) => r.participants === 0, 'the old pass to have let nobody in');
    await shot(erin, '5-erin-lobby');
    await ask(erin);
    await waitRoom('static', (r) => r.knocks === 1 && r.participants === 0, 'erin as a knock on the static room');
    await shot(erin, '5-erin-asking');
    log('5 ok: the attach secret walked in, erin knocked and dave let her in; after the open period her pass was refused, her reload is the lobby, and she asks again');
    log('all Ask to join passes ok');
  } finally {
    await browserA.close().catch(() => {});
    await browserB.close().catch(() => {});
  }
}

const watchdog = setTimeout(() => {
  console.error(`[ask-to-join] watchdog: run exceeded ${WATCHDOG_MS / 1000}s, aborting`);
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
