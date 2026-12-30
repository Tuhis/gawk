// Asks the relay whether a room's attach secret is the right one, without
// joining with it. The relay checks `attach=` before it upgrades the CONNECT
// (gawk-server internal/transport/room.go, handleRoom) and a participant
// exists only from its RoomHello, so a session opened and closed at once
// answers the question and nobody in the room sees anything.
//
// The page is in the room when it asks, so its own session goes on whatever
// the answer: a wrong secret costs nothing but the question.

import { log } from '../lib/logger';
import { DialTimeoutError, dialWebTransport, webTransportInit } from './connection';

// - 'ok': the relay took the secret.
// - 'refused': it did not. The browser hides the status, so a relay that
//   refused for another reason (a rate limit) reads the same.
// - 'unreachable': nothing answered.
export type AttachCheck = 'ok' | 'refused' | 'unreachable';

export interface AttachCheckOptions {
  serverUrl: string;
  // One or more comma-separated pinned hashes (ConnectOptions.certHashHex).
  certHashHex?: string;
  code: string;
  secret: string;
}

export async function checkAttachSecret(opts: AttachCheckOptions, signal?: AbortSignal): Promise<AttachCheck> {
  const base = opts.serverUrl.replace(/\/+$/, '');
  const q = new URLSearchParams({ attach: opts.secret });
  try {
    const wt = await dialWebTransport(
      `${base}/room/${encodeURIComponent(opts.code)}?${q.toString()}`,
      webTransportInit({ certHashHex: opts.certHashHex }),
      signal,
    );
    wt.closed?.catch(() => {});
    try {
      wt.close();
    } catch {
      // already gone; the answer stands
    }
    return 'ok';
  } catch (e) {
    if (e instanceof DialTimeoutError) return 'unreachable';
    log.info('attach secret check refused');
    return 'refused';
  }
}
