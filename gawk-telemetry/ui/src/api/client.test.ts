import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError, askQuery, deleteAnnotation, probeResolve, resolveCode, resolveRoom, runQuery } from './client.ts';

// The read-API client's write and lookup paths: what each request carries,
// and how a failure reaches the page. The views' tests exercise the reads.

afterEach(() => vi.unstubAllGlobals());

type Call = [string, RequestInit];

function stub(res: () => Response | Promise<Response>) {
  const f = vi.fn(async (_path: string, _init?: RequestInit) => res());
  vi.stubGlobal('fetch', f);
  return { f, call: (i = 0) => f.mock.calls[i] as unknown as Call };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function rejection(p: Promise<unknown>): Promise<ApiError> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(ApiError);
  return e as ApiError;
}

describe('ask (R82)', () => {
  it('POSTs the question as JSON and returns the draft', async () => {
    const { call } = stub(() => json({ sql: 'SELECT 1', explanation: 'one' }));
    const ctl = new AbortController();
    await expect(askQuery('how many?', ctl.signal)).resolves.toEqual({ sql: 'SELECT 1', explanation: 'one' });
    const [path, init] = call();
    expect(path).toBe('v1/query/ask');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init.body))).toEqual({ question: 'how many?' });
    expect(init.signal).toBe(ctl.signal);
  });

  it('surfaces the server’s own words, keeping the status', async () => {
    stub(() => new Response('ask is not configured\n', { status: 503 }));
    const e = await rejection(askQuery('q'));
    expect(e.message).toBe('ask is not configured');
    expect(e.status).toBe(503);
    expect(e.name).toBe('ApiError');
  });
});

describe('error text', () => {
  it('reads the OIDC gate’s envelope message', async () => {
    stub(() => json({ error: { code: 'rate_limited', message: 'slow down' } }, 429));
    const e = await rejection(runQuery('SELECT 1'));
    expect(e.message).toBe('slow down');
    expect(e.status).toBe(429);
  });

  it('falls back to the status when the body is empty', async () => {
    stub(() => new Response('', { status: 500 }));
    expect((await rejection(runQuery('SELECT 1'))).message).toBe('HTTP 500');
  });

  it('falls back to the status when the body cannot be read', async () => {
    stub(() => {
      const r = new Response('x', { status: 502 });
      vi.spyOn(r, 'text').mockRejectedValue(new Error('stream broke'));
      return r;
    });
    expect((await rejection(runQuery('SELECT 1'))).message).toBe('HTTP 502');
  });

  it('reports a failed delete', async () => {
    const { call } = stub(() => new Response('no such note', { status: 404 }));
    expect((await rejection(deleteAnnotation('n1'))).message).toBe('no such note');
    expect(call()[0]).toBe('v1/annotations/n1');
    expect(call()[1].method).toBe('DELETE');
  });
});

describe('resolve', () => {
  it('POSTs a broadcast code (never in the URL) and returns its key', async () => {
    const { call } = stub(() => json({ broadcastKey: 'k1' }));
    await expect(resolveCode('ABC123')).resolves.toBe('k1');
    expect(call()[0]).toBe('v1/resolve');
    expect(JSON.parse(String(call()[1].body))).toEqual({ code: 'ABC123' });
  });

  it('treats 404 and 501 as "not offered", other failures as errors', async () => {
    for (const status of [404, 501]) {
      stub(() => new Response('', { status }));
      await expect(resolveCode('X')).resolves.toBeNull();
      await expect(resolveRoom('x')).resolves.toBeNull();
    }
    stub(() => new Response('', { status: 500 }));
    expect((await rejection(resolveCode('X'))).message).toBe('HTTP 500');
    expect((await rejection(resolveRoom('x'))).status).toBe(500);
  });

  it('resolves a room code, and ignores a backend that answers with a broadcast key', async () => {
    const { call } = stub(() => json({ roomKey: 'r1' }));
    await expect(resolveRoom('lounge')).resolves.toBe('r1');
    expect(JSON.parse(String(call()[1].body))).toEqual({ room: 'lounge' });
    stub(() => json({ broadcastKey: 'k1' }));
    await expect(resolveRoom('lounge')).resolves.toBeNull();
  });

  it('probes with an empty code: only a 400 means the lookup exists', async () => {
    const { call } = stub(() => new Response('', { status: 400 }));
    await expect(probeResolve()).resolves.toBe(true);
    expect(JSON.parse(String(call()[1].body))).toEqual({ code: '' });
    stub(() => new Response('', { status: 404 }));
    await expect(probeResolve()).resolves.toBe(false);
    stub(() => Promise.reject(new TypeError('network down')));
    await expect(probeResolve()).resolves.toBe(false);
  });
});
