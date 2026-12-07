// @vitest-environment jsdom
//
// The camera's telemetry (R93 CT4, docs/97 D4, D6, §5.4): every publisher
// session reports as a broadcaster with media "camera", the room key and the
// page's chain, begins on its own hello behind the gate, and ends with the
// session however it ends.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TelemetryCollector, type TelemetryBatch } from '../../../lib/telemetry';
import type { CameraPublisherCallbacks, CameraPublisherLike, CameraStats } from '../../../transport/camera-publisher';
import { callChainId, resetCallChainForTests } from '../telemetryConsent';
import { reportingCameraPublishers } from './cameraTelemetry';

const HELLO = {
  enabled: true,
  reportIntervalMs: 1000,
  token: '00012345000102030405060708090a0ba1a2a3a4a5a6a7a8',
  broadcastKey: '1a2b3c4d5e6f',
};
const ROOM_KEY = '0a0b0c0d0e0f';

const STATS: CameraStats = {
  codec: 'vp8',
  encodeLatencyMs: 16,
  held: 0,
  encodedFps: 29.9,
  sentFps: 29.9,
  width: 640,
  height: 360,
  keyframes: 3,
  swaps: 2,
};

function harness(allowed = true) {
  const bodies: string[] = [];
  let built = 0;
  const inner: { cb: CameraPublisherCallbacks; closed: boolean[]; startFail: Error | null }[] = [];
  const outerGone: unknown[] = [];
  const factory = reportingCameraPublishers(
    (_ticket, cb) => {
      const rec = { cb, closed: [] as boolean[], startFail: null as Error | null };
      inner.push(rec);
      const p: CameraPublisherLike = {
        start: async () => {
          if (rec.startFail) throw rec.startFail;
        },
        pushFrame: () => {},
        trackChanged: () => {},
        close: (end) => rec.closed.push(end),
      };
      return p;
    },
    {
      allowed: () => allowed,
      roomKey: () => ROOM_KEY,
      newCollector: (role, media) => {
        built++;
        return new TelemetryCollector({ url: '/ingest', role, media, transport: async (_u, body) => (bodies.push(body), true) });
      },
    },
  );
  const open = () => factory('abcd', { onMinted: () => {}, onGone: (g) => outerGone.push(g) });
  const batches = () => bodies.map((b) => JSON.parse(b) as TelemetryBatch<Record<string, unknown>>);
  return { open, inner, batches, built: () => built, outerGone };
}

beforeEach(() => {
  resetCallChainForTests();
  vi.restoreAllMocks();
});

describe('camera telemetry (D6)', () => {
  it('begins on the hello, samples CameraStats, names a swap, and ends on close', async () => {
    const h = harness();
    const pub = h.open();
    await pub.start();
    const cb = h.inner[0].cb;
    cb.onTelemetryEndpoint!('https://telemetry.example/v1/ingest');
    cb.onTelemetryHello!(HELLO);
    cb.onStats!(STATS);
    cb.onCodecSwap!('avc1', 'vp09');
    pub.close(true);
    expect(h.inner[0].closed).toEqual([true]);
    const [b] = h.batches();
    expect(b).toMatchObject({ role: 'broadcaster', media: 'camera', roomKey: ROOM_KEY, final: true, broadcastKey: HELLO.broadcastKey });
    expect(b.app.surface).toBe('broadcaster');
    // The page's chain in this room, shared with the call session and faces.
    expect(b.chainId).toBe(callChainId(ROOM_KEY));
    expect(b.samples[0].stats).toMatchObject({ ...STATS });
    expect(b.samples[0].stats).toHaveProperty('documentHiddenMs');
    expect(b.events.map((e) => [e.kind, e.detail])).toEqual([
      ['camera-codec-swap', 'avc1->vp09'],
      ['ended', 'off'],
    ]);
  });

  it('a session the relay closed ends its report too, and the owner still hears it', async () => {
    const h = harness();
    const pub = h.open();
    await pub.start();
    h.inner[0].cb.onTelemetryHello!(HELLO);
    const gone = { kind: 'closed' as const, closeCode: 4000, cause: 'ended' as const, reason: 'x' };
    h.inner[0].cb.onGone(gone);
    expect(h.outerGone).toEqual([gone]);
    const [b] = h.batches();
    expect(b.final).toBe(true);
    expect(b.events.map((e) => [e.kind, e.detail])).toEqual([['ended', 'ended 4000']]);
    // A late stat from the dead session goes nowhere.
    h.inner[0].cb.onStats!(STATS);
    expect(h.batches()).toHaveLength(1);
  });

  it('each publisher is its own session', async () => {
    const h = harness();
    for (const token of [HELLO.token, '00012345ffeeddccbbaa99887766554433221100a1a2a3a4']) {
      const pub = h.open();
      await pub.start();
      h.inner[h.inner.length - 1].cb.onTelemetryHello!({ ...HELLO, token });
      pub.close(false);
    }
    expect(h.built()).toBe(2);
    expect(h.batches().map((b) => b.token)).toEqual([HELLO.token, '00012345ffeeddccbbaa99887766554433221100a1a2a3a4']);
  });

  it('behind a closed gate builds no collector and makes no request', async () => {
    const h = harness(false);
    const pub = h.open();
    await pub.start();
    const cb = h.inner[0].cb;
    cb.onTelemetryEndpoint!('https://telemetry.example/v1/ingest');
    cb.onTelemetryHello!(HELLO);
    cb.onStats!(STATS);
    cb.onCodecSwap!('avc1', 'vp09');
    pub.close(true);
    expect(h.built()).toBe(0);
    expect(h.batches()).toEqual([]);
  });

  it('a dial that fails rejects as before', async () => {
    const h = harness();
    const pub = h.open();
    h.inner[0].startFail = new Error('refused');
    await expect(pub.start()).rejects.toThrow('refused');
    h.inner[0].cb.onTelemetryHello!(HELLO);
    expect(h.built()).toBe(0);
  });
});
