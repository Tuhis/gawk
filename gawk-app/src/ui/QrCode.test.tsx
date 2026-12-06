// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QR_QUIET_MODULES, encodeQr, qrByteCapacity, qrPath, qrSidePx } from '../lib/qr';
import { QR_MAX_SHOWN_VERSION, QR_TARGET_PX, QrCode } from './QrCode';

afterEach(cleanup);

const LINK = 'https://gawk.ioio.fi/#/room/K7M2QX';

// R91 CL12 (docs/95).
describe('QrCode', () => {
  it('draws the link’s symbol as one path inside a four-module quiet zone', () => {
    render(<QrCode text={LINK} label="QR code for the call link" />);
    const svg = screen.getByRole('img', { name: 'QR code for the call link' });
    const code = encodeQr(LINK)!;
    const side = code.size + 2 * QR_QUIET_MODULES;
    expect(QR_QUIET_MODULES).toBe(4);
    expect(svg.getAttribute('viewBox')).toBe(`0 0 ${side} ${side}`);
    expect(svg.getAttribute('shape-rendering')).toBe('crispEdges');
    const paths = svg.querySelectorAll('path');
    expect(paths).toHaveLength(1);
    expect(paths[0].getAttribute('d')).toBe(qrPath(code, QR_QUIET_MODULES));
  });

  it('is dark on white whatever the theme', () => {
    render(<QrCode text={LINK} label="QR" />);
    const svg = screen.getByRole('img', { name: 'QR' });
    const rect = svg.querySelector('rect')!;
    const side = svg.getAttribute('viewBox')!.split(' ')[2];
    // The white covers the whole picture, quiet zone included, and comes
    // before the modules.
    expect(rect.getAttribute('fill')).toBe('#fff');
    expect(rect.getAttribute('width')).toBe(side);
    expect(rect.getAttribute('height')).toBe(side);
    expect(svg.firstElementChild).toBe(rect);
    expect(svg.querySelector('path')!.getAttribute('fill')).toBe('#000');
  });

  it('gives every module a whole number of pixels, two at the least', () => {
    for (let version = 1; version <= QR_MAX_SHOWN_VERSION; version++) {
      const modules = 17 + 4 * version;
      const side = qrSidePx(modules, QR_TARGET_PX);
      const px = side / (modules + 2 * QR_QUIET_MODULES);
      expect(Number.isInteger(px)).toBe(true);
      expect(px).toBeGreaterThanOrEqual(2);
      expect(side).toBeGreaterThanOrEqual(88);
      expect(side).toBeLessThanOrEqual(130);
    }
    render(<QrCode text={LINK} label="QR" />);
    const svg = screen.getByRole('img', { name: 'QR' });
    expect(svg.getAttribute('width')).toBe(String(qrSidePx(encodeQr(LINK)!.size, QR_TARGET_PX)));
    expect(svg.getAttribute('height')).toBe(svg.getAttribute('width'));
  });

  it('renders nothing for a text too long for the largest version it shows', () => {
    const fits = 'a'.repeat(qrByteCapacity(QR_MAX_SHOWN_VERSION));
    const { container, rerender } = render(<QrCode text={fits} label="QR" />);
    expect(container.querySelector('svg')).not.toBeNull();
    rerender(<QrCode text={`${fits}a`} label="QR" />);
    expect(container.innerHTML).toBe('');
  });
});
