// The libopus loader (docs/94 D2, D3): the committed module's surface and
// the once-per-page compile.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPUS_URL, loadOpus, resetOpusForTest } from './opusDecoder';
import { opusModule } from './voiceTestKit';

const bytes = () => readFileSync(new URL('../../../../opus/opus.wasm', import.meta.url));
const served = () => new Response(bytes(), { headers: { 'content-type': 'application/wasm' } });

afterEach(() => resetOpusForTest());

describe('opusDecoder.ts', () => {
  it('the asset is the committed wasm, emitted by Vite', () => {
    expect(OPUS_URL).toMatch(/opus\.wasm$/);
  });

  it('the committed module imports nothing and exports what the worklet calls (D3)', () => {
    const m = opusModule();
    expect(WebAssembly.Module.imports(m)).toEqual([]);
    const names = WebAssembly.Module.exports(m).map((e) => e.name);
    for (const n of [
      'memory',
      '_initialize',
      'malloc',
      'free',
      'gawk_dec_create',
      'gawk_dec_destroy',
      'gawk_dec_reset',
      'gawk_dec_decode',
      'gawk_packet_samples',
    ]) {
      expect(names).toContain(n);
    }
  });

  it('compiles once per page, and tries again after a failure', async () => {
    const ok = vi.fn(async () => served());
    const a = await loadOpus('/opus.wasm', ok as unknown as typeof fetch);
    const b = await loadOpus('/opus.wasm', ok as unknown as typeof fetch);
    expect(a).toBe(b);
    expect(ok).toHaveBeenCalledTimes(1);
    resetOpusForTest();
    const bad = vi.fn(async () => new Response('nope', { status: 503 }));
    await expect(loadOpus('/opus.wasm', bad as unknown as typeof fetch)).rejects.toThrow('the download failed (HTTP 503)');
    const again = await loadOpus('/opus.wasm', ok as unknown as typeof fetch);
    expect(WebAssembly.Module.imports(again)).toEqual([]);
    expect(ok).toHaveBeenCalledTimes(2);
  });
});
