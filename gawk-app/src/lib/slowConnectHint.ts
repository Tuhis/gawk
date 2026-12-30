import { useEffect, useState } from 'react';

// iCloud Private Relay stops Safari's WebTransport from connecting at all
// (measured 2026-12-29 on iOS, Safari 27.3.1, docs/gotchas.md): no packet
// reaches the relay and `ready` never settles, so the page would sit on a
// spinner until the dial's 30 s budget is spent. Nothing tells a page that
// Private Relay is on, so this waits for a connect to go unanswered and
// words it as an "if".

// A healthy dial takes a couple of round trips, and the first attempt is
// abandoned at DIAL_ATTEMPT_TIMEOUT_MS, the same 5 s.
export const SLOW_CONNECT_MS = 5_000;

// Where to turn Private Relay off, or null for a browser it does not cover.
// It covers Safari only: the other iOS browsers are WebKit too, but carry
// their own token (CriOS, FxiOS, EdgiOS) instead of Safari's Version/.
export function privateRelayHint(userAgent: string, maxTouchPoints: number): string | null {
  const phone = /iPhone|iPod|iPad/.test(userAgent);
  const mac = /Macintosh/.test(userAgent);
  if (!(phone || mac) || !/Version\/[\d.]+ (Mobile\/\w+ )?Safari\//.test(userAgent)) return null;
  // iPadOS reports a Mac user agent; its touch points give it away.
  const settings = phone || maxTouchPoints > 1 ? 'Settings' : 'System Settings';
  return `iCloud Private Relay can stop Safari from connecting. If it’s on, turn it off in ${settings} → your name → iCloud → Private Relay, then try again.`;
}

// The hint for a connect nobody has answered for SLOW_CONNECT_MS, else null.
// `waiting`: a connect is unanswered right now. `failed`: the connect ended in
// an error; a hint already up stays beside it, and a dial that failed fast
// never gets one, because something answered it.
export function useSlowConnectHint(waiting: boolean, failed: boolean): string | null {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (failed) return;
    setSlow(false);
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), SLOW_CONNECT_MS);
    return () => clearTimeout(timer);
  }, [waiting, failed]);
  if (!slow || !(waiting || failed)) return null;
  return privateRelayHint(navigator.userAgent, navigator.maxTouchPoints);
}
