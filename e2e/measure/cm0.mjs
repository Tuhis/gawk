#!/usr/bin/env node
// R89 CM0 (docs/93 §9.1): the measurement passes headless Chromium on one
// host can run. A manual tool, never run in CI; README.md says what each
// pass is evidence for and what it is not.
//
//   node e2e/measure/cm0.mjs <pass> [--runs N] [--hold S]
//
//   latency       a camera through the relay: join-to-first-face per toggle
//                 (with its breakdown), and per frame the synthetic camera's
//                 encode() → the viewer's draw, and decode → draw. Also the
//                 camera encoder's config and what it actually produced.
//   faces         one viewer watching N = 0, 1, 4, 8 cameras beside the
//                 room's stream: its browser's CPU, each face's draw rate,
//                 the stream's decode rate, long tasks, rAF rate.
//   two-encoders  one tab sharing a screen with its camera off and on, in
//                 alternating windows: each encoder's frame rate, encode
//                 queue depth and encode() → output latency.
//   wt-limit      one page opening WebTransport sessions to the relay until
//                 one fails or the cap the run sets is reached.
//
// Results: e2e/out-measure/<pass>-<time>.json (the raw records) and a
// summary on stdout. The relay listens on GAWK_E2E_RELAY_PORT (default
// 4933; :4433 is often taken by something else) and its ops listener on
// GAWK_E2E_OPS_PORT (default 2912).

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, loadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const OUT = resolve(process.env.GAWK_E2E_OUT_DIR ?? join(REPO, 'e2e', 'out-measure'));
const APP_DIR = resolve(process.env.GAWK_E2E_APP_DIR ?? join(REPO, 'gawk-app'));
const SERVER_BIN = resolve(process.env.GAWK_E2E_SERVER_BIN ?? join(REPO, 'e2e', 'bin', 'gawk-server'));
const CAMERA_FILE = resolve(process.env.CM0_CAMERA_FILE ?? join(OUT, 'camera-720p30.y4m'));
const HOOKS = readFileSync(join(HERE, 'hooks.js'), 'utf8');

const RELAY_PORT = Number(process.env.GAWK_E2E_RELAY_PORT ?? 4933);
const OPS_PORT = Number(process.env.GAWK_E2E_OPS_PORT ?? 2912);
const PREVIEW_PORT = Number(process.env.GAWK_E2E_PREVIEW_PORT ?? 4193);
const RELAY_URL = `https://127.0.0.1:${RELAY_PORT}`;
const OPS_URL = `http://127.0.0.1:${OPS_PORT}`;
const APP_URL = `http://127.0.0.1:${PREVIEW_PORT}`;
const STATIC_ROOM = 'cm0cams';
const CAMERA_ON = 'Turn camera on';
const CAMERA_OFF = 'Turn camera off';

const args = process.argv.slice(2);
const PASS = args[0];
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : def;
};

const log = (...a) => console.log(`[cm0 ${PASS}]`, ...a);
const children = [];
const browsers = [];
function fail(msg) {
  throw new Error(msg);
}

function launch(name, cmd, argv, opts = {}) {
  const logPath = join(OUT, `${PASS}-${name}.log`);
  writeFileSync(logPath, `$ ${cmd} ${argv.join(' ')}\n`);
  const child = spawn(cmd, argv, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  const entry = { name, child, buf: '', exited: null };
  const sink = (c) => {
    entry.buf += c;
    appendFileSync(logPath, c);
  };
  child.stdout.on('data', sink);
  child.stderr.on('data', sink);
  child.on('exit', (code, signal) => (entry.exited = { code, signal }));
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

function chromePath() {
  if (process.env.GAWK_E2E_CHROME) return process.env.GAWK_E2E_CHROME;
  const cache = join(homedir(), '.cache', 'ms-playwright');
  for (const d of (existsSync(cache) ? readdirSync(cache) : []).filter((n) => /^chromium-\d+$/.test(n)).sort().reverse()) {
    const p = join(cache, d, 'chrome-linux64', 'chrome');
    if (existsSync(p)) return p;
  }
  fail('no Chromium found; set GAWK_E2E_CHROME');
}

// --- CPU from /proc -----------------------------------------------------

const TICK_MS = 10; // CLK_TCK 100 on Linux
function procTable() {
  const rows = new Map();
  for (const pid of readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      // Chromium rewrites its children's titles into one space-separated string.
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split(/[\0 ]/);
      rows.set(Number(pid), {
        ppid: Number(rest[1]),
        cpuMs: (Number(rest[11]) + Number(rest[12])) * TICK_MS,
        type: cmd.find((a) => a.startsWith('--type='))?.slice(7) ?? (cmd.some((a) => a.includes('--cm0-tag=')) ? 'browser' : 'other'),
        cmd,
      });
    } catch {}
  }
  return rows;
}
// CPU ms by Chromium process type for the browser launched with this tag.
function browserCpu(tag) {
  const rows = procTable();
  const root = [...rows].find(([, r]) => r.cmd.includes(`--cm0-tag=${tag}`) && r.type === 'browser')?.[0];
  if (root === undefined) return null;
  const out = { total: 0 };
  const walk = (pid) => {
    const r = rows.get(pid);
    out.total += r.cpuMs;
    out[r.type] = (out[r.type] ?? 0) + r.cpuMs;
    for (const [c, cr] of rows) if (cr.ppid === pid) walk(c);
  };
  walk(root);
  return out;
}
function pidCpu(pid) {
  return procTable().get(pid)?.cpuMs ?? null;
}
const diff = (a, b) => Object.fromEntries(Object.keys(b).map((k) => [k, (b[k] ?? 0) - (a?.[k] ?? 0)]));

// --- stats --------------------------------------------------------------

function stats(xs) {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0 };
  const q = (p) => v[Math.min(v.length - 1, Math.floor(p * (v.length - 1)))];
  return { n: v.length, min: r1(v[0]), p25: r1(q(0.25)), median: r1(q(0.5)), p75: r1(q(0.75)), p95: r1(q(0.95)), max: r1(v[v.length - 1]) };
}
const r1 = (x) => Math.round(x * 10) / 10;

// --- relay, app, browsers -----------------------------------------------

async function startStack() {
  mkdirSync(OUT, { recursive: true });
  if (!existsSync(SERVER_BIN)) fail(`${SERVER_BIN} not found (see README.md)`);
  if (!existsSync(join(APP_DIR, 'dist', 'index.html'))) fail(`${APP_DIR}/dist missing (npm run build)`);
  const roomsFile = join(OUT, `${PASS}-rooms.json`);
  writeFileSync(roomsFile, JSON.stringify([{ code: STATIC_ROOM, displayName: 'CM0', cameras: true }]));
  const relay = launch('relay', SERVER_BIN, [
    '-dev-cert',
    '-addr', `127.0.0.1:${RELAY_PORT}`,
    '-metrics-addr', `127.0.0.1:${OPS_PORT}`,
    '-rooms', '-room-cameras', '-room-calls', '-rooms-file', roomsFile,
    '-conn-rate-limit', '1000', '-conn-burst-limit', '4000',
    // A camera counts toward -max-broadcasts (default 5: a stream and four
    // cameras) and its viewers toward the subscriber caps (docs/93 D8).
    '-max-broadcasts', '32', '-max-subscribers', '64', '-max-total-subscribers', '512',
  ]);
  const certHash = await pollFor(() => relay.buf.match(/cert_hash_hex\W*"?([0-9a-f]{64})/)?.[1], 15_000, 100, 'the dev cert hash');
  await pollFor(async () => (await fetch(`${OPS_URL}/healthz`)).ok, 15_000, 200, 'the relay');
  launch('preview', join(APP_DIR, 'node_modules', '.bin', 'vite'), ['preview', '--port', String(PREVIEW_PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: APP_DIR });
  await pollFor(async () => (await fetch(APP_URL)).ok, 20_000, 200, 'vite preview');
  return { certHash, relayPid: relay.child.pid };
}

async function launchBrowser(tag) {
  if (!existsSync(CAMERA_FILE)) fail(`${CAMERA_FILE} missing: node e2e/measure/make-camera.mjs`);
  const b = await chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: [
      '--no-sandbox',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-video-capture=${CAMERA_FILE}`,
      `--cm0-tag=${tag}`,
    ],
  });
  browsers.push(b);
  return b;
}

// cfg: { g2g, hidden, videosOff }. hidden makes the page report itself hidden, so its
// own faces never subscribe (FaceVideo closes a face on a hidden page,
// docs/93 D20) and a publisher-only participant decodes no faces.
async function participant(browser, nick, certHash, cfg = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 760 } });
  await context.grantPermissions(['camera', 'clipboard-write'], { origin: APP_URL });
  await context.addInitScript(
    ({ relay, hash, nick, cfg }) => {
      localStorage.setItem('gawk.serverUrl', relay);
      localStorage.setItem('gawk.certHashHex', hash);
      localStorage.setItem('gawk:terms-accepted', 'e2e');
      localStorage.setItem('gawk:nickname', nick);
      window.__GAWK_CONFIG__ = { requirePublishSecret: false, termsVersion: 'e2e', relayUrl: relay };
      window.__cm0cfg = cfg;
      // What to show → None: the page subscribes to no stream and no face.
      if (cfg.videosOff) localStorage.setItem('gawk:room-videos', 'off');
      if (cfg.hidden) {
        Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' });
        Object.defineProperty(document, 'hidden', { get: () => true });
      }
    },
    { relay: RELAY_URL, hash: certHash, nick, cfg },
  );
  await context.addInitScript({ content: HOOKS });
  // Workers get the hooks too: prepended to the built worker scripts.
  await context.route(/\/assets\/[^/]*worker[^/]*\.js$/, async (route) => {
    const rsp = await route.fetch();
    const body = `self.__cm0cfg=${JSON.stringify({ g2g: false })};\n${HOOKS}\n${await rsp.text()}`;
    await route.fulfill({ response: rsp, body });
  });
  const page = await context.newPage();
  const consoleLog = join(OUT, `${PASS}-console-${nick}.log`);
  writeFileSync(consoleLog, '');
  page.on('console', (m) => appendFileSync(consoleLog, `[${m.type()}] ${m.text()}\n`));
  page.on('pageerror', (e) => appendFileSync(consoleLog, `[pageerror] ${e}\n`));
  return { nick, context, page };
}

let wiggle = 0;
async function press(p, name) {
  wiggle = (wiggle + 7) % 40;
  await p.page.mouse.move(400 + wiggle, 300 + wiggle);
  await p.page.mouse.move(420 + wiggle, 310 + wiggle);
  await p.page.getByRole('button', { name, exact: true }).click();
}

async function joinRoom(p, code) {
  await p.page.goto(`${APP_URL}/#/room/${code}`);
  // A room with cameras opens on the lobby for someone following its link
  // (R91 CL9, docs/95 §5.10).
  const leave = p.page.getByRole('button', { name: 'Leave', exact: true });
  const lobby = p.page.getByRole('button', { name: 'Join call', exact: true });
  await leave.or(lobby).first().waitFor({ state: 'attached', timeout: 20_000 });
  if (await lobby.count()) await lobby.click();
  await leave.waitFor({ state: 'attached', timeout: 20_000 });
}

async function cameraOn(p) {
  await press(p, CAMERA_ON);
  await p.page.getByRole('button', { name: CAMERA_OFF, exact: true }).waitFor({ state: 'attached', timeout: 20_000 });
}

async function goLiveWithRoom(p) {
  await p.page.goto(`${APP_URL}/#/broadcast`);
  await p.page.getByRole('button', { name: 'Start a stream' }).click();
  const code = p.page.locator('code').first();
  await pollFor(async () => /^[A-Z0-9]{6}$/.test(((await code.textContent().catch(() => '')) ?? '').trim()), 30_000, 500, 'going live');
  const own = (await code.textContent()).trim();
  // A room with cameras is a call (docs/95 D18): a second page of the same
  // context starts one, the broadcaster joins it from the Room sheet, which
  // attaches the stream, and the starter page goes.
  const starter = await p.context.newPage();
  await starter.goto(`${APP_URL}/#/call`);
  await starter.getByRole('button', { name: 'Start call', exact: true }).click();
  const call = await pollFor(async () => /^#\/room\/([A-Z0-9]{6})/.exec(new URL(starter.url()).hash)?.[1], 20_000, 250, 'the call to be minted');
  await p.page.getByRole('button', { name: 'Room', exact: true }).click();
  await p.page.getByLabel('Room code or link').fill(call);
  await p.page.getByRole('button', { name: 'Join', exact: true }).click();
  const room = await pollFor(
    async () => (await p.page.locator('code').allTextContents()).map((s) => s.trim()).find((c) => /^[A-Z0-9]{6}$/.test(c) && c !== own),
    15_000,
    250,
    'the room code beside the broadcast',
  );
  await starter.close();
  return room;
}

const rec = (p) => p.page.evaluate(() => JSON.parse(JSON.stringify({ ...window.__cm0, readFrameNumber: undefined, mark: undefined })));

async function relayCameras() {
  const s = await (await fetch(`${OPS_URL}/statusz`)).json();
  return Object.values(s.broadcasts ?? {}).filter((b) => b.kind === 'camera');
}

// Sums a per-second map over [t0, t1) in wall ms.
function perSecIn(perSec, t0, t1, field) {
  let sum = 0;
  for (const [k, v] of Object.entries(perSec ?? {})) {
    const t = Number(k) * 1000;
    if (t >= t0 && t + 1000 <= t1) sum += field ? (v[field] ?? 0) : v;
  }
  return sum;
}
const fullSeconds = (t0, t1) => Math.floor(t1 / 1000) - Math.ceil(t0 / 1000);

// --- passes -------------------------------------------------------------

// The camera's own encoder: the one whose config is the camera profile's
// size (the screen's is larger), latest first.
const cameraEncoder = (r) => [...r.enc].reverse().find((e) => e.configs.some((c) => c.width <= 1280 && c.height <= 720));

async function passLatency({ certHash }) {
  const runs = opt('runs', 5);
  const hold = opt('hold', 30) * 1000;
  const pubB = await launchBrowser('pub');
  const viewB = await launchBrowser('view');
  const pub = await participant(pubB, 'alice', certHash, { g2g: true, hidden: true });
  const view = await participant(viewB, 'bob', certHash, { g2g: true });
  await joinRoom(pub, STATIC_ROOM);
  await joinRoom(view, STATIC_ROOM);
  await sleep(2000);
  const toggles = [];
  for (let i = 0; i < runs; i++) {
    await view.page.evaluate(() => {
      window.__cm0.draws = {};
      window.__cm0.g2g = [];
    });
    await pub.page.evaluate(() => (window.__cm0.encNums = []));
    const load0 = loadavg()[0];
    await press(pub, CAMERA_ON);
    const firstDraw = await pollFor(
      async () => {
        const d = await view.page.evaluate(() => Object.entries(window.__cm0.draws).find(([k]) => !k.includes('worker')));
        return d?.[1].first ?? null;
      },
      20_000,
      20,
      'the first face draw',
    );
    await sleep(hold);
    const pr = await rec(pub);
    const vr = await rec(view);
    const click = [...pr.marks].reverse().find((m) => m.name === 'click' && m.label === CAMERA_ON)?.t;
    const gum = [...pr.marks].reverse().find((m) => m.name === 'getUserMedia:resolved');
    const pubWt = [...pr.wt].reverse().find((w) => w.kind === 'camera-publish');
    const enc = cameraEncoder(pr);
    const subWt = [...vr.wt].reverse().find((w) => w.kind === 'camera-subscribe');
    const dec = vr.dec[vr.dec.length - 1];
    // Per frame: the viewer's draw of synthetic frame n against the
    // publisher's latest encode() of n before it (n repeats every 8.5 s).
    const byN = new Map();
    for (const e of pr.encNums) (byN.get(e.n) ?? byN.set(e.n, []).get(e.n)).push(e.t);
    const g2g = [];
    const decDraw = [];
    for (const d of vr.g2g) {
      const ts = (byN.get(d.n) ?? []).filter((t) => t <= d.tDrawn && t > d.tDrawn - 4000);
      if (ts.length) g2g.push(d.tDrawn - ts[ts.length - 1]);
      if (d.tDecoded !== null) decDraw.push(d.tDrawn - d.tDecoded);
    }
    const t0 = enc.tFirstChunk + 3000;
    const t1 = t0 + hold - 4000;
    const secs = fullSeconds(t0, t1);
    const t = {
      run: i + 1,
      loadavg1: [r1(load0), r1(loadavg()[0])],
      joinToFirstFaceMs: r1(firstDraw - click),
      breakdownMs: {
        clickToCapture: r1(gum.t - click),
        clickToPublishReady: pubWt?.tReady ? r1(pubWt.tReady - click) : null,
        clickToFirstEncodedChunk: r1(enc.tFirstChunk - click),
        clickToViewerDial: subWt ? r1(subWt.tNew - click) : null,
        clickToViewerSessionReady: subWt?.tReady ? r1(subWt.tReady - click) : null,
        clickToFirstDecodedFrame: dec?.tFirstFrame ? r1(dec.tFirstFrame - click) : null,
        clickToFirstDraw: r1(firstDraw - click),
      },
      captureSettings: gum,
      encoderConfigs: enc.configs,
      encodedFrameSizes: enc.frameSizes,
      steady: {
        seconds: secs,
        encodeFps: r1(perSecIn(enc.perSec, t0, t1, 'frames') / secs),
        outputKbps: r1((perSecIn(enc.perSec, t0, t1, 'bytes') * 8) / secs / 1000),
        keyframesPerSec: r1(perSecIn(enc.perSec, t0, t1, 'keyframes') / secs),
        encodeLatencyMeanMs: r1(perSecIn(enc.perSec, t0, t1, 'latSum') / perSecIn(enc.perSec, t0, t1, 'latN')),
        viewerDecodeFps: dec ? r1(perSecIn(dec.perSec, t0, t1, 'frames') / secs) : null,
        viewerDrawFps: r1(Object.entries(vr.draws).filter(([k]) => !k.includes('worker')).reduce((s, [, d]) => s + perSecIn(d.perSec, t0, t1), 0) / secs),
      },
      encodeToDrawMs: stats(g2g),
      decodeToDrawMs: stats(decDraw),
      framesMatched: g2g.length,
      framesDrawn: vr.g2g.length,
    };
    toggles.push(t);
    log(`run ${i + 1}: join→first face ${t.joinToFirstFaceMs} ms; encode→draw median ${t.encodeToDrawMs.median} p95 ${t.encodeToDrawMs.p95} (n ${g2g.length}); ${t.steady.encodeFps} fps ${t.steady.outputKbps} kbit/s; load ${t.loadavg1}`);
    await press(pub, CAMERA_OFF);
    await pollFor(async () => (await relayCameras()).length === 0, 10_000, 200, 'the camera to end');
    await sleep(3000);
  }
  return {
    toggles,
    summary: {
      joinToFirstFaceMs: stats(toggles.map((t) => t.joinToFirstFaceMs)),
      encodeToDrawMedianPerRun: stats(toggles.map((t) => t.encodeToDrawMs.median)),
      encodeToDrawP95PerRun: stats(toggles.map((t) => t.encodeToDrawMs.p95)),
      encodeFps: stats(toggles.map((t) => t.steady.encodeFps)),
      outputKbps: stats(toggles.map((t) => t.steady.outputKbps)),
      encodeLatencyMeanMs: stats(toggles.map((t) => t.steady.encodeLatencyMeanMs)),
      viewerDrawFps: stats(toggles.map((t) => t.steady.viewerDrawFps)),
    },
  };
}

async function passFaces({ certHash, relayPid }) {
  const window = opt('hold', 30) * 1000;
  const runs = opt('runs', 3);
  const steps = (process.env.CM0_FACES ?? '0,1,4,8').split(',').map(Number);
  const streamB = await launchBrowser('stream');
  const pubB = await launchBrowser('pubs');
  const viewB = await launchBrowser('view');
  const alice = await participant(streamB, 'alice', certHash, { videosOff: true, hidden: true });
  const room = await goLiveWithRoom(alice);
  const view = await participant(viewB, 'viewer', certHash);
  await joinRoom(view, room);
  const pubs = [];
  const results = [];
  for (const n of steps) {
    while (pubs.length < n) {
      const p = await participant(pubB, `cam${pubs.length + 1}`, certHash, { hidden: true, videosOff: true });
      await joinRoom(p, room);
      await cameraOn(p);
      pubs.push(p);
    }
    await pollFor(async () => (await relayCameras()).filter((c) => c.publisherActive).length === n, 20_000, 250, `${n} cameras live`);
    await sleep(8000); // settle: every face dialled and decoding
    for (let r = 0; r < runs; r++) {
      const c0 = browserCpu('view');
      const p0 = browserCpu('pubs');
      const s0 = browserCpu('stream');
      const rl0 = pidCpu(relayPid);
      const l0 = loadavg()[0];
      const t0 = Date.now();
      await sleep(window);
      const t1 = Date.now();
      const c1 = browserCpu('view');
      const p1 = browserCpu('pubs');
      const s1 = browserCpu('stream');
      const rl1 = pidCpu(relayPid);
      const vr = await rec(view);
      const secs = (t1 - t0) / 1000;
      const fs = fullSeconds(t0, t1);
      const faces = Object.entries(vr.draws)
        .filter(([k]) => !k.includes('worker'))
        .map(([k, d]) => ({ face: k, drawFps: r1(perSecIn(d.perSec, t0, t1) / fs) }));
      const workerDecs = Object.values(vr.workers).flatMap((w) => w.dec);
      const streamDecodeFps = r1(workerDecs.reduce((s, d) => s + perSecIn(d.perSec, t0, t1, 'frames'), 0) / fs);
      const pubEnc = [];
      for (const p of pubs) {
        const pr = await rec(p);
        const e = cameraEncoder(pr);
        if (e) pubEnc.push(r1(perSecIn(e.perSec, t0, t1, 'frames') / fs));
      }
      const ar = await rec(alice);
      const screenEnc = ar.enc.filter((e) => e.configs.some((c) => c.width > 1280));
      const streamEncodeFps = r1(screenEnc.reduce((s, e) => s + perSecIn(e.perSec, t0, t1, 'frames'), 0) / fs);
      // What the publishers' pages decode: nothing, if videosOff held.
      let pubDecodes = 0;
      for (const p of pubs) {
        const pr = await rec(p);
        pubDecodes += pr.dec.length + Object.values(pr.workers).reduce((s, w) => s + w.dec.length, 0);
      }
      const cpu = diff(c0, c1);
      const res = {
        cameras: n,
        run: r + 1,
        seconds: r1(secs),
        loadavg1: [r1(l0), r1(loadavg()[0])],
        viewerCpuPctOfOneCore: Object.fromEntries(Object.entries(cpu).map(([k, v]) => [k, r1((v / (secs * 1000)) * 100)])),
        publishersCpuPct: r1((diff(p0, p1).total / (secs * 1000)) * 100),
        streamerCpuPct: r1((diff(s0, s1).total / (secs * 1000)) * 100),
        relayCpuPct: rl0 !== null ? r1(((rl1 - rl0) / (secs * 1000)) * 100) : null,
        facesDrawn: faces.length,
        faceDrawFps: faces,
        streamDecodeFps,
        streamEncodeFps,
        publisherPagesDecoders: pubDecodes,
        viewerLongTaskMsPerSec: r1(perSecIn(vr.longTasks.perSec, t0, t1) / fs),
        viewerRafFps: r1(perSecIn(vr.raf.perSec, t0, t1) / fs),
        publisherEncodeFps: pubEnc,
      };
      results.push(res);
      // Kept as it goes: a later step that fails loses nothing measured.
      writeFileSync(join(OUT, `${PASS}-partial.json`), JSON.stringify(results, null, 2));
      log(
        `N=${n} run ${r + 1}: viewer CPU ${res.viewerCpuPctOfOneCore.total}% (renderer ${res.viewerCpuPctOfOneCore.renderer ?? 0}%), faces drawn ${faces.length} at ${faces.map((f) => f.drawFps).join('/')} fps, stream ${streamDecodeFps}/${streamEncodeFps} fps, pub decoders ${pubDecodes}, pubs ${pubEnc.join('/')} fps, relay ${res.relayCpuPct}%, load ${res.loadavg1}`,
      );
    }
  }
  return { results };
}

async function passTwoEncoders({ certHash }) {
  const runs = opt('runs', 3);
  const window = opt('hold', 20) * 1000;
  const b = await launchBrowser('tab');
  const alice = await participant(b, 'alice', certHash);
  await goLiveWithRoom(alice);
  await sleep(5000);
  const windows = [];
  for (let r = 0; r < runs; r++) {
    for (const cam of [false, true]) {
      if (cam) await cameraOn(alice);
      await sleep(4000);
      const c0 = browserCpu('tab');
      const l0 = loadavg()[0];
      const t0 = Date.now();
      await sleep(window);
      const t1 = Date.now();
      const c1 = browserCpu('tab');
      const ar = await rec(alice);
      const fs = fullSeconds(t0, t1);
      const live = ar.enc.filter((e) => !e.closed || perSecIn(e.perSec, t0, t1, 'frames') > 0);
      const describe = (e) => {
        const c = e.configs[e.configs.length - 1];
        const frames = perSecIn(e.perSec, t0, t1, 'frames');
        let qMax = 0;
        for (const [k, v] of Object.entries(e.perSec)) if (Number(k) * 1000 >= t0 && Number(k) * 1000 + 1000 <= t1) qMax = Math.max(qMax, v.queueMax);
        let latMax = 0;
        for (const [k, v] of Object.entries(e.perSec)) if (Number(k) * 1000 >= t0 && Number(k) * 1000 + 1000 <= t1) latMax = Math.max(latMax, v.latMax);
        return {
          config: `${c.codec} ${c.width}x${c.height} ${c.framerate}fps ${c.bitrate}bps hw=${c.hardwareAcceleration} ${c.latencyMode ?? ''}`,
          encodeFps: r1(frames / fs),
          outputFps: r1(perSecIn(e.perSec, t0, t1, 'chunks') / fs),
          kbps: r1((perSecIn(e.perSec, t0, t1, 'bytes') * 8) / fs / 1000),
          queueMean: r1(perSecIn(e.perSec, t0, t1, 'queueSum') / Math.max(1, frames)),
          queueMax: qMax,
          encodeLatencyMeanMs: r1(perSecIn(e.perSec, t0, t1, 'latSum') / Math.max(1, perSecIn(e.perSec, t0, t1, 'latN'))),
          encodeLatencyMaxMs: r1(latMax),
        };
      };
      const active = live.map(describe).filter((d) => d.encodeFps > 0);
      const secs = (t1 - t0) / 1000;
      const w = {
        run: r + 1,
        camera: cam,
        loadavg1: [r1(l0), r1(loadavg()[0])],
        tabCpuPct: Object.fromEntries(Object.entries(diff(c0, c1)).map(([k, v]) => [k, r1((v / (secs * 1000)) * 100)])),
        longTaskMsPerSec: r1(perSecIn(ar.longTasks.perSec, t0, t1) / fs),
        rafFps: r1(perSecIn(ar.raf.perSec, t0, t1) / fs),
        encoders: active,
        displayCapture: ar.marks.find((m) => m.name === 'getDisplayMedia:resolved'),
      };
      windows.push(w);
      log(`run ${r + 1} camera ${cam ? 'on ' : 'off'}: ${active.map((e) => `[${e.config}: ${e.encodeFps} fps, q ${e.queueMean}/${e.queueMax}, lat ${e.encodeLatencyMeanMs}/${e.encodeLatencyMaxMs} ms]`).join(' ')} cpu ${w.tabCpuPct.total}% load ${w.loadavg1}`);
      if (cam) {
        await press(alice, CAMERA_OFF);
        await alice.page.getByRole('button', { name: CAMERA_ON, exact: true }).waitFor({ state: 'attached', timeout: 20_000 });
      }
    }
  }
  return { windows };
}

async function passWtLimit({ certHash }) {
  const cap = opt('max', 128);
  const b = await launchBrowser('wt');
  const p = await participant(b, 'probe', certHash);
  await p.page.goto(`${APP_URL}/`);
  const out = await p.page.evaluate(
    async ({ url, hash, cap }) => {
      const bytes = new Uint8Array(hash.match(/../g).map((h) => parseInt(h, 16)));
      const open = [];
      const result = { ready: 0, failedAt: null, error: null, msToOpen: [] };
      for (let i = 0; i < cap; i++) {
        const t = performance.now();
        const wt = new WebTransport(`${url}/echo`, { serverCertificateHashes: [{ algorithm: 'sha-256', value: bytes }] });
        try {
          await Promise.race([wt.ready, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout 10s')), 10_000))]);
          result.ready++;
          result.msToOpen.push(performance.now() - t);
          open.push(wt);
        } catch (e) {
          result.failedAt = i + 1;
          result.error = String(e?.message ?? e);
          break;
        }
      }
      // All still open at the end?
      await new Promise((r) => setTimeout(r, 2000));
      let closed = 0;
      await Promise.all(open.map((w) => Promise.race([w.closed.then(() => closed++), new Promise((r) => setTimeout(r, 10))])));
      result.closedBeforeEnd = closed;
      for (const w of open) w.close();
      return result;
    },
    { url: RELAY_URL, hash: certHash, cap },
  );
  const s = await (await fetch(`${OPS_URL}/statusz`)).json().catch(() => ({}));
  out.msToOpen = stats(out.msToOpen);
  log(`${out.ready} sessions ready of ${cap} asked${out.failedAt ? `, failed at ${out.failedAt}: ${out.error}` : ''}; ${out.closedBeforeEnd} closed before the end`);
  return { cap, ...out, relaySessionsSeen: s.sessions ?? null };
}

// --- main ---------------------------------------------------------------

const PASSES = { latency: passLatency, faces: passFaces, 'two-encoders': passTwoEncoders, 'wt-limit': passWtLimit };
if (!PASSES[PASS]) {
  console.error(`usage: node e2e/measure/cm0.mjs <${Object.keys(PASSES).join('|')}> [--runs N] [--hold S]`);
  process.exit(2);
}
const watchdog = setTimeout(() => {
  console.error('[cm0] watchdog: aborting after 40 minutes');
  for (const c of children) if (!c.exited) c.child.kill('SIGKILL');
  process.exit(1);
}, 40 * 60_000);
try {
  const stack = await startStack();
  const host = { cores: (await import('node:os')).cpus().length, cpu: (await import('node:os')).cpus()[0]?.model, chromium: browsers[0]?.version() };
  const started = new Date().toISOString();
  const result = await PASSES[PASS](stack);
  host.chromium = browsers[0]?.version();
  const file = join(OUT, `${PASS}-${started.replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify({ pass: PASS, started, host, args, result }, null, 2));
  if (result.summary) log('summary', JSON.stringify(result.summary));
  log(`wrote ${file}`);
} catch (e) {
  console.error(`[cm0 ${PASS}] FAIL:`, e);
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  for (const b of browsers) await b.close().catch(() => {});
  for (const c of children) if (!c.exited) c.child.kill('SIGTERM');
  await sleep(500);
  for (const c of children) if (!c.exited) c.child.kill('SIGKILL');
}
