// Mobile review F1: whether this browser can share its screen at all, and
// what the page says when it can't. Safari on iOS 27 shares the screen
// (every iOS browser is WebKit); Android browsers and Safari before iOS 27
// have no getDisplayMedia (MDN browser-compat-data, caniuse, checked
// 2026-12-05). Feature detection decides; the user agent only picks the
// words of the "can't" card.

export type ScreenShareSupport = 'yes' | 'none' | 'unknown';

export function screenShareSupport(): ScreenShareSupport {
  if (typeof navigator === 'undefined') return 'unknown';
  const devices = (navigator as { mediaDevices?: MediaDevices }).mediaDevices;
  // No mediaDevices at all is an insecure page (or a test DOM), not a
  // browser without screen sharing: the start path reports that case.
  if (devices == null) return 'unknown';
  return typeof devices.getDisplayMedia === 'function' ? 'yes' : 'none';
}

// Whether the picker may still open now, a relay's answer after the click.
// Chromium and Firefox count a click for some seconds (transient activation);
// Safari wants the call in the click itself, so there it is always no. Every
// browser on iOS is Safari's engine, and none there says "Chrome/" or
// "Firefox/".
export function pickerOpensAfterAnAnswer(): boolean {
  if (typeof navigator === 'undefined') return false;
  const activation = (navigator as { userActivation?: { isActive: boolean } }).userActivation;
  return activation?.isActive === true && /(Chrome|Firefox)\//.test(navigator.userAgent);
}

export interface UnsupportedCopy {
  title: string;
  body: string;
}

const TITLE = 'This browser can’t share its screen';

export function unsupportedCopy(userAgent: string): UnsupportedCopy {
  // iPadOS reports a Mac user agent; its touch points give it away.
  const ios =
    /iPhone|iPad|iPod/.test(userAgent) ||
    (/Macintosh/.test(userAgent) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
  if (ios) {
    return {
      title: TITLE,
      body: 'Safari shares the screen from iOS 27 on. Update your iPhone or iPad, or start the stream on a computer.',
    };
  }
  if (/Android/.test(userAgent)) {
    return {
      title: TITLE,
      body: 'Android browsers can’t stream the screen. Start the stream on a computer, or join a room and turn your camera on.',
    };
  }
  return {
    title: TITLE,
    body: 'Start the stream in a current Chrome, Edge, Firefox or Safari, or send this page to a computer.',
  };
}
