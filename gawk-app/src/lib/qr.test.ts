import { describe, expect, it } from 'vitest';
import { QR_MAX_VERSION, encodeQr, qrByteCapacity, qrPath } from './qr';
import { QR_VECTORS } from './qr-fixture';

// The fixture's packing: row-major, most significant bit first, base64.
function pack(modules: Uint8Array): string {
  const bytes = new Uint8Array(Math.ceil(modules.length / 8));
  modules.forEach((m, i) => {
    if (m) bytes[i >> 3] |= 0x80 >> (i & 7);
  });
  return btoa(String.fromCharCode(...bytes));
}

const utf8Length = (text: string) => new TextEncoder().encode(text).length;

// R91 CL12 (docs/95): the symbol is compared whole against an independent
// encoder, with the mode, the level and the mask forced the same.
describe('known answers from an independent encoder', () => {
  it('covers versions 1 to 11, the alignment and version-information shapes above them, and all eight masks', () => {
    const versions = new Set(QR_VECTORS.map((v) => v.version));
    for (const version of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 14, 21, 27, 32, 40]) {
      expect(versions.has(version), `version ${version}`).toBe(true);
    }
    expect(QR_VECTORS.filter((v) => Object.keys(v.matrices).length === 8).length).toBeGreaterThanOrEqual(4);
  });

  for (const vector of QR_VECTORS) {
    for (const [mask, expected] of Object.entries(vector.matrices)) {
      it(`${vector.name} (version ${vector.version}), mask ${mask}`, () => {
        const code = encodeQr(vector.text, { mask: Number(mask) });
        expect(code).not.toBeNull();
        expect(code!.version).toBe(vector.version);
        expect(code!.size).toBe(17 + 4 * vector.version);
        expect(code!.mask).toBe(Number(mask));
        expect(pack(code!.modules)).toBe(expected);
      });
    }

    it(`${vector.name}: the mask it picks is the one the reference picked`, () => {
      const code = encodeQr(vector.text);
      expect(code!.mask).toBe(vector.autoMask);
      expect(pack(code!.modules)).toBe(vector.matrices[vector.autoMask]);
    });
  }
});

describe('the version', () => {
  // ISO/IEC 18004 table 7, byte mode at level M.
  it('holds the standard number of bytes', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(qrByteCapacity)).toEqual([14, 26, 42, 62, 84, 106, 122, 152, 180, 213]);
    expect(qrByteCapacity(QR_MAX_VERSION)).toBe(2331);
  });

  it('is the smallest that fits', () => {
    for (let version = 1; version < QR_MAX_VERSION; version++) {
      const full = 'a'.repeat(qrByteCapacity(version));
      // A fixed mask: the version does not depend on it, and scoring all
      // eight for 78 symbols timed the test out under coverage on CI.
      expect(encodeQr(full, { mask: 0 })?.version).toBe(version);
      expect(encodeQr(`${full}a`, { mask: 0 })?.version).toBe(version + 1);
    }
  });

  it('counts UTF-8 bytes, not characters', () => {
    // 14 bytes fit version 1; seven two-byte letters are 14, eight are 16.
    expect(utf8Length('ä'.repeat(7))).toBe(14);
    expect(encodeQr('ä'.repeat(7))?.version).toBe(1);
    expect(encodeQr('ä'.repeat(8))?.version).toBe(2);
  });

  it('an invite link naming a relay fits well inside version 10', () => {
    const link = 'https://gawk.ioio.fi/#/room/ABCDEF?relay=https%3A%2F%2Fapi.example.org%3A4433';
    expect(encodeQr(link, { maxVersion: 10 })?.version).toBe(5);
  });

  it('gives null when the text does not fit', () => {
    expect(encodeQr('a'.repeat(qrByteCapacity(10) + 1), { maxVersion: 10 })).toBeNull();
    expect(encodeQr('a'.repeat(qrByteCapacity(QR_MAX_VERSION) + 1))).toBeNull();
    expect(encodeQr('a'.repeat(qrByteCapacity(QR_MAX_VERSION)), { maxVersion: 99 })?.version).toBe(QR_MAX_VERSION);
  });
});

describe('the path', () => {
  it('covers exactly the dark modules, shifted by the quiet zone', () => {
    const code = encodeQr('https://gawk.ioio.fi/#/room/K7M2QX')!;
    const quiet = 4;
    const side = code.size + 2 * quiet;
    const painted = new Uint8Array(side * side);
    const runs = [...qrPath(code, quiet).matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g)];
    for (const [, x, y, w, back] of runs) {
      expect(back).toBe(w);
      for (let i = 0; i < Number(w); i++) painted[Number(y) * side + Number(x) + i]++;
    }
    // Nothing but runs in the string.
    expect(runs.map((r) => r[0]).join('')).toBe(qrPath(code, quiet));
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const inside = x >= quiet && y >= quiet && x < quiet + code.size && y < quiet + code.size;
        const dark = inside ? code.modules[(y - quiet) * code.size + (x - quiet)] : 0;
        expect(painted[y * side + x]).toBe(dark);
      }
    }
  });
});
