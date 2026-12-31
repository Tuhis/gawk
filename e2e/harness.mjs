// What the browser scripts share: starting and logging child processes,
// finding a browser, and waiting. Teardown and diagnostics stay in each
// script, since they close over its own state.

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// The script's launch(name, cmd, args, opts): spawns a child whose
// stdout+stderr stream to <out>/<name>.log and into an in-memory buffer
// (entry.buf), and adds its entry to `children` for the script's cleanup.
export function launcher(out, children) {
  return (name, cmd, args, opts = {}) => {
    const logPath = join(out, `${name}.log`);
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
  };
}

const chromeCandidates = () =>
  process.env.GAWK_E2E_CHROME
    ? [process.env.GAWK_E2E_CHROME]
    : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];

// An installed Chrome/Chromium: GAWK_E2E_CHROME or the usual system paths.
export function systemChromePath() {
  const candidates = chromeCandidates();
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error(`no Chrome found (tried ${candidates.join(', ')}); set GAWK_E2E_CHROME`);
}

// The same, then Playwright's cached Chromium; null when there is none.
export function chromePath() {
  for (const c of chromeCandidates()) if (existsSync(c)) return c;
  const cache = join(homedir(), '.cache', 'ms-playwright');
  if (existsSync(cache)) {
    for (const d of readdirSync(cache).filter((n) => /^chromium-\d+$/.test(n)).sort().reverse()) {
      for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const p = join(cache, d, sub);
        if (existsSync(p)) return p;
      }
    }
  }
  return null;
}

export async function waitForHttp(url, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await sleep(200);
  }
  throw new Error(`timeout waiting for ${what} at ${url}`);
}

// Polls until fn is truthy. An fn that throws ends the wait at once.
export async function pollFor(fn, timeoutMs, intervalMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await sleep(intervalMs);
  }
  throw new Error(`timeout waiting for ${what}`);
}

// The other kind of polling, for the scripts whose fail() also prints and
// sets the exit code: pollFor returns fn's value, and an fn that throws is
// tried again until the deadline, which reports its last error.
export function retryingPollers(fail) {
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
  return { pollFor, waitForHttp };
}
