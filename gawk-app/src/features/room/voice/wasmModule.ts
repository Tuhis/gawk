// Fetching and compiling one of the app's wasm assets (rnnoise.wasm,
// opus.wasm): streaming where the server says application/wasm (nginx and
// Vite both do), else from the bytes. Rejects with a short reason a panel
// or a log line can show.
export async function compileWasm(url: string, fetchFn: typeof fetch = (...a) => fetch(...a)): Promise<WebAssembly.Module> {
  let res: Response;
  try {
    res = await fetchFn(url);
  } catch {
    throw new Error('the download failed');
  }
  if (!res.ok) throw new Error(`the download failed (HTTP ${res.status})`);
  try {
    const streaming =
      typeof WebAssembly.compileStreaming === 'function' &&
      (res.headers.get('content-type') ?? '').startsWith('application/wasm');
    return streaming ? await WebAssembly.compileStreaming(res) : await WebAssembly.compile(await res.arrayBuffer());
  } catch (e) {
    throw new Error(`it could not be compiled (${e instanceof Error ? e.message : String(e)})`);
  }
}
