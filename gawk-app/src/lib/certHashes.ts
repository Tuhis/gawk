// A hash list from a typed value ("a, b"), a stored array or a config array:
// trimmed, lowercased, empties and repeats dropped. Not validated as hex
// beyond that: a wrong hash fails the handshake, which is the one honest
// signal (the routing parser is the strict one, for links).
export function normalizeCertHashes(value: unknown): string[] {
  const parts: unknown[] = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const out: string[] = [];
  for (const p of parts) {
    if (typeof p !== 'string') continue;
    const clean = p.trim().toLowerCase();
    if (clean !== '' && !out.includes(clean)) out.push(clean);
  }
  return out;
}
