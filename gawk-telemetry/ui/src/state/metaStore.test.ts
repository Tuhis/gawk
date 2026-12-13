import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FieldDoc, Meta } from '../api/types.ts';
import { fieldDoc, fieldsForRole, useMetaStore } from './metaStore.ts';

// What the deployment can do, asked once at boot: capabilities, the field
// catalogue, and the browser's clock skew against the service.

const meta = (serverNowMs: number): Meta => ({
  retentionDays: 14,
  rawFromMs: 1,
  scrapeIntervalMs: 5000,
  annotations: true,
  sql: false,
  resolve: true,
  streamIntervalMs: 2000,
  serverNowMs,
});

const field = (name: string, roles: string[], legacy?: boolean): FieldDoc => ({
  name,
  roles,
  semantic: 'gauge',
  legacy,
});

beforeEach(() => useMetaStore.setState({ meta: null, fields: [], clockSkewMs: 0, error: null }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('meta store', () => {
  it('loads capabilities and the catalogue, and measures how far ahead this browser runs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const fields = [field('sentFps', ['broadcaster'])];
    const f = vi.fn(async (path: string) =>
      new Response(JSON.stringify(path === 'v1/meta' ? meta(1_000_000 - 90_000) : fields), {
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', f);
    await useMetaStore.getState().load();
    expect(f.mock.calls.map((c) => c[0]).sort()).toEqual(['v1/fields', 'v1/meta']);
    const s = useMetaStore.getState();
    expect(s.meta?.annotations).toBe(true);
    expect(s.fields).toEqual(fields);
    expect(s.clockSkewMs).toBe(90_000);
    expect(s.error).toBeNull();
  });

  it('keeps every optional surface hidden when /v1/meta is missing (an older backend)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    await useMetaStore.getState().load();
    expect(useMetaStore.getState().meta).toBeNull();
    expect(useMetaStore.getState().error).toBe('HTTP 404');
  });

  it('records a non-Error failure as text', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject('offline')));
    await useMetaStore.getState().load();
    expect(useMetaStore.getState().error).toBe('offline');
  });
});

describe('field catalogue', () => {
  const fields = [
    field('SentFps', ['broadcaster'], true),
    field('sentFps', ['broadcaster']),
    field('bitrate', ['broadcaster', 'viewer']),
    field('decodedFps', ['viewer']),
  ];

  it('finds a field’s entry, or nothing for a field this build has no type for', () => {
    expect(fieldDoc(fields, 'bitrate')?.roles).toEqual(['broadcaster', 'viewer']);
    expect(fieldDoc(fields, 'mystery')).toBeUndefined();
  });

  it('lists a role’s fields, current spellings first then legacy ones', () => {
    expect(fieldsForRole(fields, 'broadcaster').map((f) => f.name)).toEqual(['bitrate', 'sentFps', 'SentFps']);
    expect(fieldsForRole(fields, 'viewer').map((f) => f.name)).toEqual(['bitrate', 'decodedFps']);
  });
});
