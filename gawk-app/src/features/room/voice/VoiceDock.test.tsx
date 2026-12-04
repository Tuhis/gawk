// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { VoiceDock } from './VoicePanel';
import { useVoiceStore } from './voiceStore';
import { useRoomStore } from '../../../state/roomStore';
import type { VoiceActions } from './useRoomVoice';
import {
  ROOM_CLIENT_WEB_VIEWER,
  ROOM_STATE_FLAG_DYNAMIC,
  ROOM_VOICE_KIND_GAWK,
  ROOM_VOICE_KIND_MUMBLE,
  type RoomState,
} from '../../../transport/wire';

// The dock while the room's chrome is faded (P4 follow-up): the buttons go
// with the chrome, a small pill stays — the mic's state and who is talking.

const snapshot: RoomState = {
  flags: ROOM_STATE_FLAG_DYNAMIC,
  caps: 0,
  seq: 3,
  yourId: 7,
  code: 'AB2CD3',
  displayName: '',
  creatorToken: new Uint8Array(0),
  key: new Uint8Array(0),
  attachments: [],
  participants: [
    { id: 7, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname: 'me', identity: '' },
    { id: 8, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname: 'alice', identity: '' },
  ],
};

const actions = new Proxy({}, { get: () => vi.fn() }) as unknown as VoiceActions;

function dock(compact: boolean) {
  return <VoiceDock snapshot={snapshot} actions={actions} onOpenPanel={() => {}} compact={compact} />;
}

beforeEach(() => {
  useRoomStore.setState({
    voiceRoster: [
      { session: 3, kind: ROOM_VOICE_KIND_MUMBLE, participantId: 0, flags: 0, name: 'bob' },
      { session: 9, kind: ROOM_VOICE_KIND_GAWK, participantId: 8, flags: 0, name: 'alice [web]' },
      { session: 42, kind: ROOM_VOICE_KIND_GAWK, participantId: 7, flags: 0, name: 'me [web]' },
    ],
  } as never);
  useVoiceStore.getState().set({ phase: 'connected', ownSession: 42, talkMode: 'vad', speaking: [], talking: false });
});

afterEach(() => {
  cleanup();
  useVoiceStore.getState().reset();
});

describe('VoiceDock, compact', () => {
  it('drops the buttons and keeps the mic state, live', () => {
    render(dock(true));
    const d = screen.getByTestId('voice-dock');
    expect(d.dataset.compact).toBe('true');
    expect(within(d).queryAllByRole('button')).toHaveLength(0);
    const mic = within(d).getByRole('img', { name: 'Microphone on' });
    expect(mic.dataset.speaking).toBeUndefined();
    // Green only while talking.
    act(() => useVoiceStore.getState().set({ talking: true }));
    expect(mic.dataset.speaking).toBe('true');
  });

  it('says muted when the mic is off', () => {
    useVoiceStore.getState().set({ selfMuted: true });
    render(dock(true));
    expect(within(screen.getByTestId('voice-dock')).getByRole('img', { name: 'Microphone off' })).toBeTruthy();
  });

  it('push to talk, not held: the mic waits (held, the dock stays whole: below)', () => {
    useVoiceStore.getState().set({ talkMode: 'ptt' });
    render(dock(true));
    const d = screen.getByTestId('voice-dock');
    expect(within(d).getByRole('img', { name: 'Push to talk' })).toBeTruthy();
  });

  it('listen only: says so instead of a mic', () => {
    useVoiceStore.getState().set({ listenOnly: true });
    render(dock(true));
    expect(within(screen.getByTestId('voice-dock')).getByRole('img', { name: 'Listening only' })).toBeTruthy();
  });

  it('shows only who is talking right now', () => {
    render(dock(true));
    const d = screen.getByTestId('voice-dock');
    expect(within(d).queryAllByTestId('dock-talker')).toHaveLength(0);
    act(() => useVoiceStore.getState().set({ speaking: [9, 3] }));
    expect(within(d).getAllByTestId('dock-talker').map((e) => e.getAttribute('aria-label'))).toEqual([
      'bob speaking',
      'alice speaking',
    ]);
  });

  it('grows back into the full dock when the chrome returns', () => {
    const { rerender } = render(dock(true));
    rerender(dock(false));
    const d = screen.getByTestId('voice-dock');
    expect(d.dataset.compact).toBeUndefined();
    expect(within(d).getByRole('button', { name: 'Mute microphone' })).toBeTruthy();
  });

  it('stays full while its popover is open or focus is inside it', () => {
    const { rerender } = render(dock(false));
    const d = screen.getByTestId('voice-dock');
    fireEvent.click(within(d).getByRole('button', { name: 'Microphone settings' }));
    rerender(dock(true));
    expect(screen.getByTestId('voice-mic-popover')).toBeTruthy();
    expect(d.dataset.compact).toBeUndefined();
    fireEvent.keyDown(document, { key: 'Escape' });
    // Escape puts focus back on the caret: still full.
    expect(d.dataset.compact).toBeUndefined();
    fireEvent.blur(within(d).getByRole('button', { name: 'Microphone settings' }), { relatedTarget: document.body });
    expect(d.dataset.compact).toBe('true');
  });

  it('a click’s focus does not hold it whole (only keyboard focus does)', () => {
    const matches = Element.prototype.matches;
    const spy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, sel: string) {
      return sel === ':focus-visible' ? false : matches.call(this, sel);
    });
    try {
      const { rerender } = render(dock(false));
      const d = screen.getByTestId('voice-dock');
      const mute = within(d).getByRole('button', { name: 'Mute microphone' });
      fireEvent.focus(mute);
      fireEvent.click(mute);
      rerender(dock(true));
      expect(d.dataset.compact).toBe('true');
    } finally {
      spy.mockRestore();
    }
  });

  // Review finding (PR 918): holding Hold to talk still with the mouse lets
  // the chrome fade; collapsing then unmounted the button mid-hold, so its
  // pointerup never came and the mic stayed held after the user let go.
  it('stays full while push to talk is held, so Hold to talk is never unmounted mid-hold', () => {
    useVoiceStore.getState().set({ talkMode: 'ptt', pttHeld: true });
    const { rerender } = render(dock(false));
    const d = screen.getByTestId('voice-dock');
    const hold = within(d).getByRole('button', { name: /Talking/ });
    rerender(dock(true));
    expect(d.dataset.compact).toBeUndefined();
    expect(hold.isConnected).toBe(true);
    act(() => useVoiceStore.getState().set({ pttHeld: false }));
    expect(d.dataset.compact).toBe('true');
  });
});

