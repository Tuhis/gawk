// @vitest-environment jsdom
// The stored choice and the gate (R93 CT3, docs/97 D1, D3, D4, §5.1).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRoomStore } from '../../state/roomStore';
import { ROOM_CAP_CAMERA, ROOM_CAP_VOICE, ROOM_STATE_FLAG_DYNAMIC, type RoomState } from '../../transport/wire';
import {
  CALL_DIAGNOSTICS_KEY,
  callChainId,
  callTelemetryAllowed,
  currentRoomKey,
  loadCallDiagnostics,
  resetCallDiagnosticsForTests,
  resetCallChainForTests,
  saveCallDiagnostics,
  telemetryAllowedIn,
} from './telemetryConsent';

function room(caps: number): RoomState {
  return {
    flags: ROOM_STATE_FLAG_DYNAMIC,
    caps,
    seq: 1,
    yourId: 1,
    code: 'AB2CD3',
    displayName: '',
    creatorToken: new Uint8Array(0),
    key: new Uint8Array([1, 2, 3, 4, 5, 6]),
    attachments: [],
    participants: [],
  };
}

beforeEach(() => {
  localStorage.clear();
  useRoomStore.getState().reset();
  resetCallChainForTests();
  vi.restoreAllMocks();
});

describe('the stored choice (§5.1)', () => {
  it('is on or off, and anything else is a question never answered', () => {
    expect(loadCallDiagnostics()).toBeNull();
    saveCallDiagnostics(true);
    expect(localStorage.getItem(CALL_DIAGNOSTICS_KEY)).toBe('on');
    expect(loadCallDiagnostics()).toBe(true);
    saveCallDiagnostics(false);
    expect(localStorage.getItem(CALL_DIAGNOSTICS_KEY)).toBe('off');
    expect(loadCallDiagnostics()).toBe(false);
    for (const junk of ['ON', 'true', '1', 'yes', '']) {
      localStorage.setItem(CALL_DIAGNOSTICS_KEY, junk);
      expect(loadCallDiagnostics()).toBeNull();
    }
  });

  // Review finding on #942: an untick this page could not save must still
  // hold for the page's life, or a blocked store turns "no" into yes.
  it('an answer the store refused holds for the page', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    saveCallDiagnostics(false);
    expect(loadCallDiagnostics()).toBe(false);
    expect(telemetryAllowedIn(room(ROOM_CAP_CAMERA))).toBe(false);
    saveCallDiagnostics(true);
    expect(loadCallDiagnostics()).toBe(true);
    vi.restoreAllMocks();
    resetCallDiagnosticsForTests();
  });

  it('a store that cannot be read is not chosen', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(loadCallDiagnostics()).toBeNull();
  });
});

describe('the gate (D1, D3, D4)', () => {
  it('a room without cameras always reports, whatever was chosen', () => {
    expect(telemetryAllowedIn(null)).toBe(true);
    expect(telemetryAllowedIn(room(0))).toBe(true);
    expect(telemetryAllowedIn(room(ROOM_CAP_VOICE))).toBe(true);
    saveCallDiagnostics(false);
    expect(telemetryAllowedIn(room(ROOM_CAP_VOICE))).toBe(true);
  });

  it('a call reports unless the choice is off: never chosen is yes, as the box starts ticked', () => {
    const call = room(ROOM_CAP_CAMERA | ROOM_CAP_VOICE);
    expect(telemetryAllowedIn(call)).toBe(true);
    saveCallDiagnostics(false);
    expect(telemetryAllowedIn(call)).toBe(false);
    saveCallDiagnostics(true);
    expect(telemetryAllowedIn(call)).toBe(true);
  });

  it('reads the room store as it is now', () => {
    useRoomStore.getState().replaceState(room(ROOM_CAP_CAMERA));
    expect(callTelemetryAllowed()).toBe(true);
    expect(currentRoomKey()).toBe('010203040506');
    saveCallDiagnostics(false);
    expect(callTelemetryAllowed()).toBe(false);
    useRoomStore.getState().reset();
    expect(currentRoomKey()).toBeNull();
  });
});

describe('the page chain in a call (D12)', () => {
  it('is one handle per room, and another for another room', () => {
    const a = callChainId('010203040506');
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(callChainId('010203040506')).toBe(a);
    expect(callChainId('0a0b0c0d0e0f')).not.toBe(a);
    expect(callChainId(null)).toBeNull();
  });
});
