import { createHash } from 'node:crypto';
import { APP_SLUG } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { encodeQr } from './qr.ts';

const hash = (text: string) => {
  const rows = encodeQr(text).modules.map((row) => row.map(Number).join(''));
  return createHash('sha256').update(rows.join('\n')).digest('hex').slice(0, 16);
};

describe('encodeQr', () => {
  // Codes that Apple's QR reader decoded back to this text: the fullest one of a few versions.
  it.each([
    [14, 1, '373babe76d962d23'],
    [213, 10, '0e62dab0b74c6cbf'],
    [251, 11, '417fe2f9157b4bf9'],
    [331, 13, '86c464ee88546b1d'],
    [412, 15, '08abd1e02c593a1c'],
  ])('draws %i bytes as version %i', (length, version, drawn) => {
    const text = 'https://a.example/?'.repeat(30).slice(0, length);
    expect(encodeQr(text).size).toBe(version * 4 + 17);
    expect(hash(text)).toBe(drawn);
  });

  it('fits a pairing QR for the longest hostname', () => {
    const host = [...Array.from({ length: 3 }, () => 'a'.repeat(63)), 'b'.repeat(61)].join('.');
    expect(host).toHaveLength(253);
    const query = new URLSearchParams({ v: '1', secret: 'A'.repeat(22), host: `https://${host}` });
    expect(() => encodeQr(`${APP_SLUG}://pair?${query}`)).not.toThrow();
  });
});
