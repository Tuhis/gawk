import { afterEach, describe, expect, it } from 'vitest';
import { screenShareSupport, unsupportedCopy } from './phoneCapture';

afterEach(() => {
  delete (navigator as { mediaDevices?: unknown }).mediaDevices;
});

describe('screen sharing support (mobile review F1)', () => {
  it('a browser whose mediaDevices has no getDisplayMedia cannot share', () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {} });
    expect(screenShareSupport()).toBe('none');
  });

  it('getDisplayMedia present means it can', () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: () => {} } });
    expect(screenShareSupport()).toBe('yes');
  });

  it('no mediaDevices at all is not a verdict (an insecure page, or a test DOM)', () => {
    expect(screenShareSupport()).toBe('unknown');
  });

  it('names the iOS update on an iPhone, and the camera on Android', () => {
    expect(unsupportedCopy('Mozilla/5.0 (iPhone; CPU iPhone OS 26_5 like Mac OS X)').body).toMatch(/iOS 27/);
    expect(unsupportedCopy('Mozilla/5.0 (Linux; Android 15; Pixel 9)').body).toMatch(/camera/);
    expect(unsupportedCopy('Mozilla/5.0 (X11; Linux x86_64)').body).not.toMatch(/iOS|Android/);
  });
});
