import { describe, expect, it } from 'vitest';
import { voiceFooterFit } from './footerFit';

// Where a voice-only room's voice sits in the footer (P4): `room` is the
// row's width left once voice, the two gaps and the padding are taken.
describe('voiceFooterFit', () => {
  it('centres voice when each side fits in its half', () => {
    expect(voiceFooterFit({ left: 400, right: 300, voice: 170, room: 800 })).toBe('centre');
    expect(voiceFooterFit({ left: 400, right: 400, voice: 170, room: 800 })).toBe('centre');
  });

  it('puts voice evenly between the groups when one side is wider than its half', () => {
    expect(voiceFooterFit({ left: 401, right: 300, voice: 170, room: 800 })).toBe('between');
    expect(voiceFooterFit({ left: 500, right: 300, voice: 170, room: 800 })).toBe('between');
  });

  it('stacks voice when the groups and voice do not fit in one row', () => {
    expect(voiceFooterFit({ left: 500, right: 301, voice: 170, room: 800 })).toBe('stacked');
  });

  it('an empty voice slot never stacks', () => {
    expect(voiceFooterFit({ left: 900, right: 900, voice: 0, room: 100 })).toBe('between');
  });
});
