import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  absoluteTime,
  axisTime,
  clockTime,
  compactTime,
  confidence,
  EMPTY,
  hhmm,
  rangeLabel,
  shortDate,
  shortId,
  timeOfDay,
  timeZone,
  timeZoneLabel,
  tooltipTime,
  withUnit,
} from './format.ts';

// R31/R36: absolute time is the axis for everything historical, on a 24-hour
// clock, with the zone said rather than assumed. Built from local-time Date
// parts so the assertions hold in any TZ the CI runner has.

const at = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => new Date(y, mo, d, h, mi, s).getTime();

afterEach(() => vi.restoreAllMocks());

describe('absolute time', () => {
  it('renders a missing, zero or non-finite instant as the em dash', () => {
    for (const f of [absoluteTime, shortDate, compactTime, timeOfDay]) {
      expect(f(undefined)).toBe(EMPTY);
      expect(f(null)).toBe(EMPTY);
      expect(f(0)).toBe(EMPTY);
      expect(f(NaN)).toBe(EMPTY);
    }
  });

  it('uses a 24-hour clock everywhere', () => {
    const evening = at(2026, 10, 4, 21, 4, 5);
    expect(timeOfDay(evening)).toMatch(/21.04.05/);
    expect(clockTime(evening)).toMatch(/21.04.05/);
    expect(hhmm(evening)).toMatch(/^21.04$/);
    expect(absoluteTime(evening)).toMatch(/2026.*21.04.05$/);
    expect(absoluteTime(evening)).not.toMatch(/PM/i);
  });

  it('shows the year in a table cell only when it is not this one', () => {
    const now = at(2026, 10, 30, 12);
    expect(compactTime(at(2026, 10, 4, 20, 23, 58), now)).not.toContain('2026');
    expect(compactTime(at(2026, 10, 4, 20, 23, 58), now)).toMatch(/20.23.58$/);
    expect(compactTime(at(2025, 10, 4, 20, 23, 58), now)).toContain('2025');
  });

  it('labels an axis tick by day at midnight, by minute on the minute, else to the second', () => {
    const midnight = axisTime(at(2026, 9, 31));
    expect(midnight).not.toMatch(/\d\d.\d\d/);
    expect(midnight).toContain('31');
    expect(axisTime(at(2026, 9, 31, 9, 30))).toMatch(/^09.30$/);
    expect(axisTime(at(2026, 9, 31, 9, 30, 15))).toMatch(/^09.30.15$/);
  });

  it('collapses the date of a range whose ends share a day', () => {
    const from = at(2026, 9, 31, 9, 0, 0);
    const same = rangeLabel(from, at(2026, 9, 31, 10, 30, 0));
    expect(same).toBe(`${absoluteTime(from)} → ${timeOfDay(at(2026, 9, 31, 10, 30, 0))}`);
    const next = at(2026, 10, 1, 1, 0, 0);
    expect(rangeLabel(from, next)).toBe(`${absoluteTime(from)} → ${absoluteTime(next)}`);
    expect(rangeLabel(0, next)).toBe(EMPTY);
  });

  it('names the zone in a tooltip', () => {
    const t = at(2026, 9, 31, 9, 0, 0);
    expect(tooltipTime(t)).toBe(`${absoluteTime(t)} ${timeZoneLabel(t)}`);
    expect(timeZoneLabel(t)).not.toBe('');
  });

  it('falls back to the IANA zone, then to "local", when Intl cannot say', () => {
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation((() => {
      throw new Error('no Intl');
    }) as never);
    expect(timeZone()).toBe('local');
    expect(timeZoneLabel()).toBe('local');
  });

  it('uses the zone name when the short label has no timeZoneName part', () => {
    const Real = Intl.DateTimeFormat;
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(((...args: ConstructorParameters<typeof Real>) => {
      const f = new Real(...args);
      return Object.assign(Object.create(f), {
        formatToParts: () => [],
        resolvedOptions: () => ({ ...f.resolvedOptions(), timeZone: 'Europe/Helsinki' }),
      });
    }) as never);
    expect(timeZoneLabel()).toBe('Europe/Helsinki');
  });
});

describe('values in prose', () => {
  it('keeps whole numbers whole and gives fractions digits by magnitude', () => {
    expect(withUnit(412, 'drops')).toBe('412 drops');
    expect(withUnit(1.234, '%')).toBe('1.23 %');
    expect(withUnit(1.234, '%', 1)).toBe('1.2 %');
    expect(withUnit(12.34)).toBe('12.3');
    expect(withUnit(-123.4, 'ms')).toBe('-123 ms');
    expect(withUnit(undefined, 'ms')).toBe(EMPTY);
    expect(withUnit(Infinity)).toBe(EMPTY);
  });

  it('states confidence as a percentage', () => {
    expect(confidence(0.6)).toBe('60%');
    expect(confidence(undefined)).toBe(EMPTY);
  });

  it('shortens an id to a recognisable prefix', () => {
    expect(shortId('abcdef0123456789')).toBe('abcdef01');
    expect(shortId('abcdef0123456789', 4)).toBe('abcd');
  });
});
