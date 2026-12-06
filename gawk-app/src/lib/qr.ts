// A QR code encoder (ISO/IEC 18004), first-party so the app takes no
// dependency for one small picture (R91 CL12, docs/95). Scope: byte mode
// (UTF-8), error correction level M, versions 1 to 40, the smallest version
// that fits, all eight masks scored by the standard penalty rules.
//
// Coordinates are (x, y) = (column, row) from the top-left corner.

export interface QrCode {
  version: number;
  // Modules per side: 17 + 4 × version, without the quiet zone.
  size: number;
  // The mask pattern in use, 0 to 7.
  mask: number;
  // Row-major, size × size; 1 is a dark module.
  modules: Uint8Array;
}

export interface QrOptions {
  // The largest version to use; a text that needs more gives null.
  maxVersion?: number;
  // Force a mask pattern instead of picking the best one (tests).
  mask?: number;
}

export const QR_MAX_VERSION = 40;

// Level M, indexed by version (index 0 unused): error correction codewords
// per block, and the number of blocks (ISO/IEC 18004 table 9).
const EC_PER_BLOCK = [
  0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26,
  26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
];
const BLOCKS = [
  0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16,
  17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
];
// Level M in the format information.
const FORMAT_LEVEL_M = 0;

const MODE_BYTE = 0b0100;

// The modules left for data and error correction once the function
// patterns, format and version information are placed.
function rawDataModules(version: number): number {
  let n = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    n -= (25 * align - 10) * align - 55;
    if (version >= 7) n -= 36;
  }
  return n;
}

function totalCodewords(version: number): number {
  return rawDataModules(version) >> 3;
}

function dataCodewords(version: number): number {
  return totalCodewords(version) - EC_PER_BLOCK[version] * BLOCKS[version];
}

// The character count field of byte mode.
function countBits(version: number): number {
  return version < 10 ? 8 : 16;
}

// The most UTF-8 bytes a version holds at level M.
export function qrByteCapacity(version: number): number {
  return (dataCodewords(version) * 8 - 4 - countBits(version)) >> 3;
}

// ---- Reed–Solomon over GF(2^8), polynomial x^8 + x^4 + x^3 + x^2 + 1 ----

const GF_EXP = new Uint8Array(510);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_EXP[i + 255] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

// The generator polynomial (x − α^0)(x − α^1)…(x − α^(degree−1)), highest
// power first, without its leading 1.
function rsGenerator(degree: number): Uint8Array {
  const g = new Uint8Array(degree);
  g[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      g[j] = gfMul(g[j], root);
      if (j + 1 < degree) g[j] ^= g[j + 1];
    }
    root = gfMul(root, 2);
  }
  return g;
}

// The remainder of data · x^degree divided by the generator.
function rsRemainder(data: Uint8Array, generator: Uint8Array): Uint8Array {
  const degree = generator.length;
  const rem = new Uint8Array(degree);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.copyWithin(0, 1);
    rem[degree - 1] = 0;
    for (let i = 0; i < degree; i++) rem[i] ^= gfMul(generator[i], factor);
  }
  return rem;
}

// ---- Codewords ----

// Mode, count, the bytes, terminator and padding: exactly the version's
// data codewords.
function dataBytes(bytes: Uint8Array, version: number): Uint8Array {
  const capacity = dataCodewords(version);
  const out = new Uint8Array(capacity);
  let bit = 0;
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--, bit++) {
      if ((value >>> i) & 1) out[bit >> 3] |= 0x80 >> (bit & 7);
    }
  };
  put(MODE_BYTE, 4);
  put(bytes.length, countBits(version));
  for (const b of bytes) put(b, 8);
  // The terminator (up to four zero bits) and the zero bits to the next
  // byte boundary are already there: the array starts as zeros.
  bit = Math.min(bit + 4, capacity * 8);
  bit = (bit + 7) & ~7;
  for (let pad = 0xec; bit < capacity * 8; pad ^= 0xec ^ 0x11) put(pad, 8);
  return out;
}

// Splits the data into blocks, adds each block's error correction and
// interleaves both.
function interleave(data: Uint8Array, version: number): Uint8Array {
  const blocks = BLOCKS[version];
  const ecLen = EC_PER_BLOCK[version];
  const total = totalCodewords(version);
  const shortBlocks = blocks - (total % blocks);
  const shortData = Math.floor(total / blocks) - ecLen;
  const generator = rsGenerator(ecLen);

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let i = 0, at = 0; i < blocks; i++) {
    const len = shortData + (i < shortBlocks ? 0 : 1);
    const block = data.subarray(at, at + len);
    at += len;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, generator));
  }

  const out = new Uint8Array(total);
  let n = 0;
  for (let i = 0; i <= shortData; i++) {
    for (const block of dataBlocks) if (i < block.length) out[n++] = block[i];
  }
  for (let i = 0; i < ecLen; i++) {
    for (const block of ecBlocks) out[n++] = block[i];
  }
  return out;
}

// ---- The symbol ----

// The centres of the alignment patterns along one axis.
function alignmentCentres(version: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const out = [6];
  const last = version * 4 + 10;
  for (let i = count - 2; i >= 0; i--) out.push(last - i * step);
  return out;
}

// BCH(15,5) format information with the fixed mask.
function formatBits(mask: number): number {
  const data = (FORMAT_LEVEL_M << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

// BCH(18,6) version information (version 7 and up).
function versionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

class Symbol {
  readonly version: number;
  readonly size: number;
  readonly modules: Uint8Array;
  // 1 where a function pattern, the format or the version information is:
  // those modules take no data and no mask.
  private readonly reserved: Uint8Array;

  constructor(version: number) {
    this.version = version;
    this.size = 17 + 4 * version;
    this.modules = new Uint8Array(this.size * this.size);
    this.reserved = new Uint8Array(this.size * this.size);
    this.drawFunctionPatterns();
  }

  private set(x: number, y: number, dark: boolean): void {
    const i = y * this.size + x;
    this.modules[i] = dark ? 1 : 0;
    this.reserved[i] = 1;
  }

  private drawFunctionPatterns(): void {
    const { size, version } = this;
    for (let i = 0; i < size; i++) {
      this.set(6, i, i % 2 === 0);
      this.set(i, 6, i % 2 === 0);
    }
    // Finders with their separators, over the timing patterns' ends.
    for (const [cx, cy] of [
      [3, 3],
      [size - 4, 3],
      [3, size - 4],
    ]) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || x >= size || y < 0 || y >= size) continue;
          const ring = Math.max(Math.abs(dx), Math.abs(dy));
          this.set(x, y, ring !== 2 && ring !== 4);
        }
      }
    }
    const centres = alignmentCentres(version);
    const lastCentre = centres.length - 1;
    centres.forEach((cx, i) => {
      centres.forEach((cy, j) => {
        // The three corners that hold a finder.
        if ((i === 0 && j === 0) || (i === 0 && j === lastCentre) || (i === lastCentre && j === 0)) return;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) this.set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      });
    });
    // Reserves the format area; the real bits follow the mask choice.
    this.drawFormat(0);
    if (version >= 7) {
      const bits = versionBits(version);
      for (let i = 0; i < 18; i++) {
        const dark = ((bits >>> i) & 1) === 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        this.set(a, b, dark);
        this.set(b, a, dark);
      }
    }
  }

  // Both copies of the format information, and the dark module.
  drawFormat(mask: number): void {
    const { size } = this;
    const bits = formatBits(mask);
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) this.set(8, i, bit(i));
    this.set(8, 7, bit(6));
    this.set(8, 8, bit(7));
    this.set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) this.set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) this.set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) this.set(8, size - 15 + i, bit(i));
    this.set(8, size - 8, true);
  }

  // The codewords, most significant bit first, in two-module columns from
  // the bottom-right corner, alternating upwards and downwards.
  drawCodewords(codewords: Uint8Array): void {
    const { size } = this;
    let bit = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      // The vertical timing pattern's column is skipped whole.
      if (right === 6) right = 5;
      const upward = ((right + 1) & 2) === 0;
      for (let step = 0; step < size; step++) {
        const y = upward ? size - 1 - step : step;
        for (let j = 0; j < 2; j++) {
          const i = y * size + right - j;
          if (this.reserved[i]) continue;
          // Any remainder bits past the last codeword stay light.
          if (bit < codewords.length * 8) {
            this.modules[i] = (codewords[bit >> 3] >>> (7 - (bit & 7))) & 1;
          }
          bit++;
        }
      }
    }
  }

  // XORs a mask over the data modules; applying it twice undoes it.
  applyMask(mask: number): void {
    const { size } = this;
    const hit = MASKS[mask];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        if (!this.reserved[i] && hit(x, y)) this.modules[i] ^= 1;
      }
    }
  }

  // The penalty score of ISO/IEC 18004 §7.8.3, lower is better.
  penalty(): number {
    const { size, modules } = this;
    const at = (x: number, y: number) => modules[y * size + x];
    let score = 0;

    // N1: runs of five or more of one colour, in rows and in columns.
    // N3: 1:1:3:1:1 with four light modules on either side.
    for (let line = 0; line < size; line++) {
      for (let axis = 0; axis < 2; axis++) {
        let run = 0;
        let colour = -1;
        let window = 0;
        for (let i = 0; i < size; i++) {
          const m = axis === 0 ? at(i, line) : at(line, i);
          if (m === colour) {
            run++;
          } else {
            if (run >= 5) score += run - 2;
            colour = m;
            run = 1;
          }
          window = ((window << 1) | m) & 0x7ff;
          if (i >= 10 && (window === 0b10111010000 || window === 0b00001011101)) score += 40;
        }
        if (run >= 5) score += run - 2;
      }
    }

    // N2: every 2 × 2 block of one colour.
    for (let y = 0; y < size - 1; y++) {
      for (let x = 0; x < size - 1; x++) {
        const m = at(x, y);
        if (m === at(x + 1, y) && m === at(x, y + 1) && m === at(x + 1, y + 1)) score += 3;
      }
    }

    // N4: how far the share of dark modules is from half, in steps of 5 %.
    let dark = 0;
    for (const m of modules) dark += m;
    score += Math.floor(Math.abs(dark * 20 - modules.length * 10) / modules.length) * 10;
    return score;
  }
}

// Encodes a text as a QR code, or null when it does not fit in
// `maxVersion` (40 by default).
export function encodeQr(text: string, options: QrOptions = {}): QrCode | null {
  const maxVersion = Math.min(options.maxVersion ?? QR_MAX_VERSION, QR_MAX_VERSION);
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= maxVersion && qrByteCapacity(version) < bytes.length) version++;
  if (version > maxVersion) return null;

  const symbol = new Symbol(version);
  symbol.drawCodewords(interleave(dataBytes(bytes, version), version));

  let mask = options.mask ?? -1;
  if (mask < 0 || mask > 7) {
    let best = Infinity;
    for (let candidate = 0; candidate < 8; candidate++) {
      symbol.applyMask(candidate);
      symbol.drawFormat(candidate);
      const score = symbol.penalty();
      if (score < best) {
        best = score;
        mask = candidate;
      }
      symbol.applyMask(candidate);
    }
  }
  symbol.applyMask(mask);
  symbol.drawFormat(mask);
  return { version, size: symbol.size, mask, modules: symbol.modules };
}

// The light margin a scanner needs around the symbol, in modules
// (ISO/IEC 18004 §6.3.8).
export const QR_QUIET_MODULES = 4;

// The side of a drawn symbol with its quiet zone, in pixels: every module a
// whole number of pixels (so all are the same width on screen), two at the
// least, and the side no smaller than `targetPx`.
export function qrSidePx(modules: number, targetPx: number): number {
  const side = modules + 2 * QR_QUIET_MODULES;
  return side * Math.max(2, Math.ceil(targetPx / side));
}

// The dark modules as one SVG path in module units, inside a quiet zone of
// `quiet` modules: horizontal runs, one subpath each.
export function qrPath(code: QrCode, quiet: number): string {
  const { size, modules } = code;
  let d = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!modules[y * size + x]) continue;
      const start = x;
      while (x + 1 < size && modules[y * size + x + 1]) x++;
      d += `M${start + quiet} ${y + quiet}h${x - start + 1}v1h-${x - start + 1}z`;
    }
  }
  return d;
}
