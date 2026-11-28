// RNNoise for room voice (R80, docs/81 D2–D4, D13): the SIMD check and the
// module download. The wasm is built from pinned source in gawk-app/rnnoise/
// (never hand-edited: CI rebuilds it and byte-compares) and Vite emits it as
// a content-hashed asset, fetched only when someone joins voice with the
// microphone. The worklet instantiates the compiled module itself
// (voiceFraming.ts).

import rnnoiseUrl from '../../../../rnnoise/rnnoise.wasm?url';
import { compileWasm } from './wasmModule';

export const RNNOISE_URL: string = rnnoiseUrl;

// The smallest module that uses a v128 instruction (wasm-feature-detect's
// SIMD probe): it validates only where the engine has wasm SIMD, which the
// one RNNoise build needs (D3).
const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

// Synchronous, so it runs before the first getUserMedia (D13).
export function wasmSimdSupported(): boolean {
  try {
    return typeof WebAssembly === 'object' && WebAssembly.validate(SIMD_PROBE);
  } catch {
    return false;
  }
}

// Fetches and compiles the module (wasmModule.ts). Rejects with a short
// reason the Audio section can show.
export function compileRnnoise(url: string = RNNOISE_URL, fetchFn?: typeof fetch): Promise<WebAssembly.Module> {
  return compileWasm(url, fetchFn);
}
