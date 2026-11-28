// libopus for room voice playout (R90, docs/94 D2, D3): the decoder the
// playout worklet runs. The wasm is built from pinned source in
// gawk-app/opus/ (never hand-edited: CI rebuilds it and byte-compares) and
// Vite emits it as a content-hashed asset, fetched when someone joins voice.
// The worklet instantiates the compiled module itself (voicePlayout.ts).

import opusUrl from '../../../../opus/opus.wasm?url';
import { compileWasm } from './wasmModule';

export const OPUS_URL: string = opusUrl;

let compiled: Promise<WebAssembly.Module> | null = null;

// The compiled module, fetched once per page: a rejoin and the next room
// reuse it. A failure is not cached, so the next join tries again.
export function loadOpus(url: string = OPUS_URL, fetchFn?: typeof fetch): Promise<WebAssembly.Module> {
  compiled ??= compileWasm(url, fetchFn).catch((e) => {
    compiled = null;
    throw e;
  });
  return compiled;
}

// Test-only: forget the cached module.
export function resetOpusForTest(): void {
  compiled = null;
}
