// @vitest-environment jsdom
//
// R99 (docs/102 D3): which rooms this tab keeps the OBS stream in.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readObsArmed, writeObsArmed } from './obsRoom';

beforeEach(() => sessionStorage.clear());

describe('armed rooms (R99)', () => {
  it('is per room code, case-insensitive like the relay, and holds no secret', () => {
    writeObsArmed('DevRoom', true);
    expect(readObsArmed('devroom')).toBe(true);
    expect(readObsArmed('other')).toBe(false);
    expect(Object.values({ ...sessionStorage })).toEqual(['1']);
    writeObsArmed('DEVROOM', false);
    expect(readObsArmed('devroom')).toBe(false);
  });

  it('an empty code (a mint before its first state) is never armed or written', () => {
    writeObsArmed('', true);
    expect(sessionStorage.length).toBe(0);
    expect(readObsArmed('')).toBe(false);
  });

  it('a storage that refuses costs only the memory of it', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(() => writeObsArmed('devroom', true)).not.toThrow();
    vi.restoreAllMocks();
  });
});
