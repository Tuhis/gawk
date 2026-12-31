// The bytes of a WebCodecs BufferSource, as a view (no copy). Tests for a view
// instead of naming SharedArrayBuffer, which is undefined on pages that are
// not cross-origin isolated (this app never is).
export function bufferSourceBytes(src: AllowSharedBufferSource): Uint8Array {
  return ArrayBuffer.isView(src)
    ? new Uint8Array(src.buffer, src.byteOffset, src.byteLength)
    : new Uint8Array(src);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// The chunks as one message, in a buffer of its own.
export function concatChunks(chunks: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

// Reads a server-opened uni stream to its end and returns its bytes as one
// message (the relay's control messages each ride a stream of their own, and
// may arrive in several chunks). Null once it passes `limit` bytes, where one
// is given; the stream is cancelled then.
export async function readStreamBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array<ArrayBuffer>>;
export async function readStreamBytes(
  stream: ReadableStream<Uint8Array>,
  limit: number,
): Promise<Uint8Array<ArrayBuffer> | null>;
export async function readStreamBytes(
  stream: ReadableStream<Uint8Array>,
  limit = Infinity,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      chunks.push(value);
      total += value.length;
      if (total > limit) {
        void reader.cancel().catch(() => {});
        return null;
      }
    }
  } finally {
    reader.releaseLock();
  }
  return concatChunks(chunks);
}
