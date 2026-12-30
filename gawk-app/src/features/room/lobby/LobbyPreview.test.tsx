// @vitest-environment jsdom
//
// The lobby preview's microphone level (R98, docs/101 §5.1). A microphone
// that opened by itself on arrival (D2) does so before any tap, when Chrome
// creates an AudioContext suspended: the meter must resume it, and resume it
// again on the first tap, or it reads silence (review of #990).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { LobbyPreview } from './LobbyPreview';
import { MIC_SETTINGS_LABEL } from './lobbyCopy';
import { initialLobbyState } from './lobbyDevices';
import type { LobbyDevicesHandle } from './useLobbyDevices';

class FakeContext {
  static made: FakeContext[] = [];
  state: AudioContextState = 'suspended';
  resume = vi.fn(async () => {
    // Chrome keeps it suspended until the page has been tapped.
    if (FakeContext.tapped) this.state = 'running';
  });
  close = vi.fn(async () => {});
  static tapped = false;
  constructor() {
    FakeContext.made.push(this);
  }
  createMediaStreamSource() {
    return { connect: () => {}, disconnect: () => {} };
  }
  createAnalyser() {
    return { fftSize: 512, getFloatTimeDomainData: () => {} };
  }
}

function handle(stream: MediaStream): LobbyDevicesHandle {
  const state = initialLobbyState({ micDeviceId: null, cameraDeviceId: null });
  return {
    offer: { mic: true, camera: false },
    state: { ...state, mic: { ...state.mic, on: true, stream } },
    set: async () => {},
    select: async () => {},
    handOff: () => ({ mic: true, camera: false }),
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  FakeContext.made = [];
  FakeContext.tapped = false;
});

describe('the microphone level', () => {
  it('resumes its audio context, and again on the first tap while it is suspended', async () => {
    vi.stubGlobal('AudioContext', FakeContext);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    render(<LobbyPreview name="Sami" handle={handle({} as MediaStream)} />);
    expect(FakeContext.made).toHaveLength(1);
    const ctx = FakeContext.made[0];
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(ctx.state).toBe('suspended');
    FakeContext.tapped = true;
    fireEvent.pointerDown(document.body);
    expect(ctx.resume).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    expect(ctx.state).toBe('running');
    // Once is enough.
    fireEvent.pointerDown(document.body);
    expect(ctx.resume).toHaveBeenCalledTimes(2);
  });
});

describe('the device popover', () => {
  it('closes on a press outside and on Escape, which it marks used so a panel under it stays', () => {
    const h = handle({} as MediaStream);
    const devices = ['a', 'b'].map((id) => ({ deviceId: id, label: id }) as MediaDeviceInfo);
    h.state = { ...h.state, mic: { ...h.state.mic, on: false, stream: null, devices } };
    render(<LobbyPreview name="Sami" handle={h} />);
    const caret = screen.getByRole('button', { name: MIC_SETTINGS_LABEL });
    const isOpen = () => caret.getAttribute('aria-expanded') === 'true';

    fireEvent.click(caret);
    expect(isOpen()).toBe(true);
    // From a choice inside it: a radio button is not a text field.
    const notUsed = fireEvent.keyDown(screen.getAllByRole('radio')[0], { key: 'Escape' });
    expect(isOpen()).toBe(false);
    expect(notUsed).toBe(false);

    fireEvent.click(caret);
    expect(isOpen()).toBe(true);
    fireEvent.pointerDown(screen.getAllByRole('radio')[0]);
    expect(isOpen()).toBe(true);
    fireEvent.pointerDown(document.body);
    expect(isOpen()).toBe(false);
  });
});
