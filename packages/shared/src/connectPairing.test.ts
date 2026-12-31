import { createHash, createHmac } from 'node:crypto';
import { expect, it } from 'vitest';
import { APP_SLUG } from './app.ts';
import { generateIdentity } from './connect.ts';
import {
  buildConnectQr,
  connectJoinCredential,
  connectJoinDigest,
  connectMac,
  deriveConnectPairing,
  isConnectCredential,
  newConnectSecret,
  parseConnectQr,
  verifyConnectMac,
} from './connectPairing.ts';

const object = 'ab'.repeat(32);
const secret = Uint8Array.from({ length: 32 }, (_, i) => i);

it('derives what the contract names, checked against Node crypto', async () => {
  const hmac = (label: string) => createHmac('sha256', secret).update(label).digest();
  const keys = await deriveConnectPairing(secret);
  expect(keys.join).toBe(hmac(`${APP_SLUG}-connect/v2/join`).toString('base64url'));
  expect(Buffer.from(keys.pin)).toEqual(hmac(`${APP_SLUG}-connect/v2/pin`));
  const digits = hmac(`${APP_SLUG}-connect/v2/code`).readUInt32BE(0) % 1e8;
  expect(keys.code).toBe(String(digits).padStart(8, '0'));
  // Fixed values, so the phone's copy can be compared with this one.
  expect(keys.code).toMatch(/^\d{8}$/);
  expect(await connectJoinDigest(keys.join)).toBe(createHash('sha256').update(keys.join).digest('hex'));
  expect(isConnectCredential(connectJoinCredential(object, keys.join))).toBe(true);
});

it('round-trips a QR and refuses everything else', async () => {
  const desktop = (await generateIdentity()).id;
  const fresh = newConnectSecret();
  const text = buildConnectQr({ object, desktop, secret: fresh });
  expect(text).toBe(`${APP_SLUG}-connect:2:${object}:${desktop}:${Buffer.from(fresh).toString('base64url')}`);
  expect(parseConnectQr(text)).toEqual({ object, desktop, secret: fresh });
  for (const bad of [
    '',
    desktop,
    text.replace(':2:', ':1:'),
    text.toUpperCase(),
    `${text}:x`,
    `${text}A`,
    text.slice(0, -1),
    `https://example.com/${text}`,
  ])
    expect(parseConnectQr(bad)).toBeNull();
  expect(() => buildConnectQr({ object, desktop, secret: new Uint8Array(31) })).toThrow();
});

it('accepts only the proof for exactly these peers', async () => {
  const [desktop, phone, other] = (await Promise.all([1, 2, 3].map(() => generateIdentity()))).map(
    (identity) => identity.id,
  ) as [string, string, string];
  const { pin } = await deriveConnectPairing(secret);
  const mac = await connectMac(pin, object, desktop, phone);
  expect(await verifyConnectMac(pin, object, desktop, phone, mac)).toBe(true);
  expect(await verifyConnectMac(pin, object, desktop, other, mac)).toBe(false);
  expect(await verifyConnectMac(pin, object, other, phone, mac)).toBe(false);
  expect(await verifyConnectMac(pin, 'cd'.repeat(32), desktop, phone, mac)).toBe(false);
  const { pin: wrong } = await deriveConnectPairing(newConnectSecret());
  expect(await verifyConnectMac(wrong, object, desktop, phone, mac)).toBe(false);
  for (const bad of ['', 'x', `${mac}=`, mac.slice(1)])
    expect(await verifyConnectMac(pin, object, desktop, phone, bad)).toBe(false);
});
