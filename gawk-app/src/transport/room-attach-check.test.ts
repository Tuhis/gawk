// The question a room's secret is asked with before a stream starts: which
// URL it dials, that a taken session is closed at once (nobody joins), and
// what each answer means.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkAttachSecret } from './room-attach-check';
import { DIAL_TIMEOUT_MS } from './connection';

const dialed: { url: string; closed: number; streams: number }[] = [];

function install(ready: () => Promise<void>) {
  dialed.length = 0;
  vi.stubGlobal(
    'WebTransport',
    class {
      ready = ready();
      closed = new Promise(() => {});
      rec = { url: '', closed: 0, streams: 0 };
      constructor(url: string) {
        this.rec.url = url;
        dialed.push(this.rec);
      }
      createBidirectionalStream() {
        this.rec.streams++;
      }
      close() {
        this.rec.closed++;
      }
    },
  );
}
const opts = { serverUrl: 'https://relay.example:4433/', code: 'vip room', secret: 'a&b=c' };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('checkAttachSecret', () => {
  it('dials the join route with the secret, and leaves without joining when it is taken', async () => {
    install(() => Promise.resolve());
    expect(await checkAttachSecret(opts)).toBe('ok');
    expect(dialed).toEqual([{ url: 'https://relay.example:4433/room/vip%20room?attach=a%26b%3Dc', closed: 1, streams: 0 }]);
  });

  it('a refused dial is a refused secret', async () => {
    install(() => Promise.reject(new Error('Opening handshake failed.')));
    expect(await checkAttachSecret(opts)).toBe('refused');
  });

  it('silence is not blamed on the secret', async () => {
    vi.useFakeTimers();
    install(() => new Promise(() => {}));
    const answer = checkAttachSecret(opts);
    await vi.advanceTimersByTimeAsync(DIAL_TIMEOUT_MS + 1);
    expect(await answer).toBe('unreachable');
  });
});
