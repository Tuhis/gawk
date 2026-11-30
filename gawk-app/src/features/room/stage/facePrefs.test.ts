// @vitest-environment jsdom
//
// What a device remembers about faces (R89, docs/93 §5.5, §5.6).
import { beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_HIDDEN_CAMERA_ROOMS,
  loadFacesDocked,
  loadFacesSide,
  loadHiddenCameras,
  saveFacesDocked,
  saveFacesSide,
  saveHiddenCameras,
  loadFaceSpots,
  saveFaceSpots,
  withSpot,
} from './facePrefs';

beforeEach(() => localStorage.clear());

describe('face preferences', () => {
  it('faces ride their streams until the device docks them (OD4)', () => {
    expect(loadFacesDocked()).toBe(false);
    saveFacesDocked(true);
    expect(loadFacesDocked()).toBe(true);
    expect(localStorage.getItem('gawk:room-faces-docked')).toBe('1');
    saveFacesDocked(false);
    expect(loadFacesDocked()).toBe(false);
    expect(localStorage.getItem('gawk:room-faces-docked')).toBeNull();
  });

  it('Focus keeps its faces on the left until they are dragged to the right', () => {
    expect(loadFacesSide()).toBe('left');
    saveFacesSide('right');
    expect(loadFacesSide()).toBe('right');
    saveFacesSide('left');
    expect(localStorage.getItem('gawk:room-faces-side')).toBeNull();
    localStorage.setItem('gawk:room-faces-side', 'nonsense');
    expect(loadFacesSide()).toBe('left');
  });

  it('hidden cameras are remembered per room', () => {
    expect(loadHiddenCameras('ab2cd3')).toEqual([]);
    saveHiddenCameras('ab2cd3', ['alice']);
    saveHiddenCameras('zz9zz9', ['bob', 'carol']);
    expect(loadHiddenCameras('ab2cd3')).toEqual(['alice']);
    expect(loadHiddenCameras('zz9zz9')).toEqual(['bob', 'carol']);
    saveHiddenCameras('ab2cd3', []);
    expect(loadHiddenCameras('ab2cd3')).toEqual([]);
    expect(JSON.parse(localStorage.getItem('gawk:room-hidden-cameras')!)).toEqual([{ code: 'zz9zz9', names: ['bob', 'carol'] }]);
    saveHiddenCameras('zz9zz9', []);
    expect(localStorage.getItem('gawk:room-hidden-cameras')).toBeNull();
  });

  it('forgets the least recently changed room past the cap, and never a room without a code', () => {
    for (let i = 0; i <= MAX_HIDDEN_CAMERA_ROOMS; i++) saveHiddenCameras(`room${i}`, ['x']);
    expect(loadHiddenCameras('room0')).toEqual([]);
    expect(loadHiddenCameras(`room${MAX_HIDDEN_CAMERA_ROOMS}`)).toEqual(['x']);
    saveHiddenCameras('', ['x']);
    expect(loadHiddenCameras('')).toEqual([]);
  });

  it('reads a malformed store as nothing remembered', () => {
    localStorage.setItem('gawk:room-hidden-cameras', '{not json');
    expect(loadHiddenCameras('ab2cd3')).toEqual([]);
    localStorage.setItem('gawk:room-hidden-cameras', JSON.stringify([{ code: 'ab2cd3', names: 'alice' }, 7, null]));
    expect(loadHiddenCameras('ab2cd3')).toEqual([]);
  });

  // CM10 (D28, D29): where dragged faces sit.
  describe('dragged faces', () => {
    it('are remembered per room, by nickname, apart for Focus and for tiles', () => {
      expect(loadFaceSpots('focus', 'ab2cd3')).toEqual([]);
      saveFaceSpots('focus', 'ab2cd3', [{ name: 'Aino', x: 0.5, y: 0.25 }]);
      saveFaceSpots('tile', 'ab2cd3', [{ name: 'Mika', x: 1, y: 0 }]);
      expect(loadFaceSpots('focus', 'ab2cd3')).toEqual([{ name: 'Aino', x: 0.5, y: 0.25 }]);
      expect(loadFaceSpots('tile', 'ab2cd3')).toEqual([{ name: 'Mika', x: 1, y: 0 }]);
      expect(loadFaceSpots('focus', 'zz9zz9')).toEqual([]);
      expect(loadFaceSpots('focus', '')).toEqual([]);
    });

    it('a room with no spot left is forgotten', () => {
      saveFaceSpots('focus', 'ab2cd3', [{ name: 'Aino', x: 0.5, y: 0.25 }]);
      saveFaceSpots('focus', 'ab2cd3', []);
      expect(localStorage.getItem('gawk:room-face-spots')).toBeNull();
    });

    it(`keeps the ${MAX_HIDDEN_CAMERA_ROOMS} most recently changed rooms`, () => {
      for (let i = 0; i <= MAX_HIDDEN_CAMERA_ROOMS; i++) saveFaceSpots('tile', `room${i}`, [{ name: 'A', x: 0, y: 0 }]);
      expect(loadFaceSpots('tile', 'room0')).toEqual([]);
      expect(loadFaceSpots('tile', `room${MAX_HIDDEN_CAMERA_ROOMS}`)).toHaveLength(1);
    });

    it('anything malformed reads as nothing remembered; a bad entry is skipped', () => {
      localStorage.setItem('gawk:room-face-spots', '{nope');
      expect(loadFaceSpots('focus', 'ab2cd3')).toEqual([]);
      localStorage.setItem(
        'gawk:room-face-spots',
        JSON.stringify([{ code: 'ab2cd3', spots: [{ name: 'A', x: 2, y: 0 }, { name: '', x: 0, y: 0 }, { name: 'B', x: 0.5, y: 1 }, { name: 'B', x: 0, y: 0 }] }]),
      );
      expect(loadFaceSpots('focus', 'ab2cd3')).toEqual([{ name: 'B', x: 0.5, y: 1 }]);
    });

    it('a face put somewhere moves to the end of the order; null removes it', () => {
      const spots = [
        { name: 'A', x: 0, y: 0 },
        { name: 'B', x: 1, y: 1 },
      ];
      expect(withSpot(spots, 'A', { x: 0.5, y: 0.5 })).toEqual([
        { name: 'B', x: 1, y: 1 },
        { name: 'A', x: 0.5, y: 0.5 },
      ]);
      expect(withSpot(spots, 'B', null)).toEqual([{ name: 'A', x: 0, y: 0 }]);
    });
  });
});
