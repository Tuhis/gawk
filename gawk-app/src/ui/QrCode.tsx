import { useMemo } from 'react';
import { QR_QUIET_MODULES, encodeQr, qrPath, qrSidePx } from '../lib/qr';
import styles from './QrCode.module.css';

// Past this the modules are too small to scan off a screen at this size,
// so a longer text draws nothing.
export const QR_MAX_SHOWN_VERSION = 10;
// The side the picture aims for, in CSS pixels (the design canvas's 88). A
// module is a whole number of pixels, so the side is at least this and
// grows with the text (qrSidePx).
export const QR_TARGET_PX = 88;

// A QR code of `text`: dark modules on white whatever the theme, since a
// scanner needs that contrast and polarity. Renders nothing for a text that
// does not fit.
export function QrCode({ text, label, className }: { text: string; label: string; className?: string }) {
  const code = useMemo(() => encodeQr(text, { maxVersion: QR_MAX_SHOWN_VERSION }), [text]);
  if (code === null) return null;
  const side = code.size + 2 * QR_QUIET_MODULES;
  const px = qrSidePx(code.size, QR_TARGET_PX);
  return (
    <svg
      className={[styles.qr, className].filter(Boolean).join(' ')}
      width={px}
      height={px}
      viewBox={`0 0 ${side} ${side}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={side} height={side} fill="#fff" />
      <path d={qrPath(code, QR_QUIET_MODULES)} fill="#000" />
    </svg>
  );
}
