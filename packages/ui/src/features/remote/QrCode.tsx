import { useMemo } from 'react';
import { encodeQr, qrPath } from './qr.ts';

/**
 * A pairing QR. The one for a self-managed phone only holds this computer's address. One that holds a secret is `secret`:
 * its text is drawn and nothing else, so no attribute or screen reader repeats it.
 */
export function QrCode({ text, size = 176, secret }: { text: string; size?: number; secret?: boolean }) {
  const { d, view } = useMemo(() => qrPath(encodeQr(text)), [text]);
  return (
    <svg
      className="qr-svg"
      width={size}
      height={size}
      viewBox={`0 0 ${view} ${view}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={secret ? 'QR code for your phone' : `QR code for ${text}`}
      {...(secret ? {} : { 'data-qr': text })}
    >
      <rect width={view} height={view} fill="#fff" />
      <path d={d} fill="#0b0d12" />
    </svg>
  );
}
