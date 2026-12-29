// Shared broadcast-code helpers for the production UI (landing code entry,
// routing, viewer). The relay mints 6-char codes from an unambiguous alphabet
// (no 0/O/1/I/L); BROADCAST_ID_ALPHABET is the source of truth in wire.ts.
import { BROADCAST_ID_ALPHABET } from '../transport/wire';

export const BROADCAST_ID_LENGTH = 6;

// Uppercase and keep only alphabet characters, capped at the code length.
// Used by the segmented code input to filter typing and paste.
export function sanitizeBroadcastId(raw: string): string {
  let out = '';
  for (const ch of raw.toUpperCase()) {
    if (BROADCAST_ID_ALPHABET.includes(ch)) out += ch;
    if (out.length === BROADCAST_ID_LENGTH) break;
  }
  return out;
}

// The code in a piece of pasted text ("code: K7QMXR", " K7QMXR", "K7Q-MXR"),
// or null. A word can look like a code ("stream"), so one written in capitals
// wins, then one with a digit, then the last.
export function findBroadcastId(text: string): string | null {
  const words = text.split(/[^A-Za-z0-9]+/).filter((w) => isValidBroadcastId(w.toUpperCase()));
  const found = words.find((w) => w === w.toUpperCase()) ?? words.find((w) => /\d/.test(w)) ?? words.at(-1);
  if (found !== undefined) return found.toUpperCase();
  // One code with separators in it, and nothing else.
  const joined = text.toUpperCase().replace(/[\s-]+/g, '');
  return isValidBroadcastId(joined) ? joined : null;
}

export function isValidBroadcastId(id: string): boolean {
  return id.length === BROADCAST_ID_LENGTH && sanitizeBroadcastId(id) === id;
}
