// @vitest-environment jsdom
//
// Mobile review F11: a touch screen has no push-to-talk key. Its hold
// button says "Hold to talk", and the key picker is left out.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { HoldToTalk, PttKeyPicker } from './VoicePanel';
import { holdToTalkLabel } from './voicePrefs';
import { TOUCH_QUERY } from '../../../lib/touch';
import type { VoiceActions } from './useRoomVoice';

const actions = { setPttHeld: () => {}, setPttKey: () => {} } as unknown as VoiceActions;

function touchScreen(on: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: on && query === TOUCH_QUERY,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('push to talk on a touch screen', () => {
  it('labels the hold button without a key', () => {
    expect(holdToTalkLabel('KeyV', false, true)).toBe('Hold to talk');
    expect(holdToTalkLabel('KeyV', false, false)).toBe('Hold V');
    expect(holdToTalkLabel('KeyV', true, true)).toBe('Talking…');
  });

  it('leaves the key picker out', () => {
    touchScreen(true);
    const { container } = render(<PttKeyPicker actions={actions} pttKey="KeyV" />);
    expect(container.textContent).toBe('');
  });

  it('keeps the key picker with a keyboard', () => {
    touchScreen(false);
    render(<PttKeyPicker actions={actions} pttKey="KeyV" />);
    expect(screen.getByText('V')).toBeTruthy();
  });

  it('renders the hold button it is given', () => {
    touchScreen(true);
    render(<HoldToTalk actions={actions} held={false} label={holdToTalkLabel('KeyV', false, true)} />);
    expect(screen.getByRole('button', { name: 'Hold to talk' })).toBeTruthy();
  });
});
