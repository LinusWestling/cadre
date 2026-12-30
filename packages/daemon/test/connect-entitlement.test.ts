import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONNECT_BETA_ENV,
  type ConnectEntitlement,
  ConnectEntitlements,
  ENTITLEMENT_FILE,
  ENTITLEMENT_MAX_MS,
  entitled,
} from '../src/core/connectEntitlement.ts';
import { tempDir } from './support/tmp.ts';

const NOW = 1_800_000_000_000;
const DEVICE = 'device-1';

const record = (over: Partial<ConnectEntitlement> = {}): ConnectEntitlement => ({
  version: 1,
  account: 'account-1',
  deviceId: DEVICE,
  issuedAt: NOW - 60_000,
  expiresAt: NOW + 60 * 60_000,
  ...over,
});

async function issued(contents: unknown, opts: { enabled?: boolean; now?: () => number } = {}) {
  const dataDir = await tempDir();
  if (contents !== undefined)
    await writeFile(
      path.join(dataDir, ENTITLEMENT_FILE),
      typeof contents === 'string' ? contents : JSON.stringify(contents),
    );
  const entitlements = new ConnectEntitlements({
    dataDir,
    enabled: opts.enabled ?? true,
    now: opts.now ?? (() => NOW),
  });
  await entitlements.load();
  return { entitlements, dataDir };
}

describe('entitled', () => {
  it('widens only the device it names, and only while it is valid', () => {
    expect(entitled(record(), DEVICE, NOW)).toBe(true);
    expect(entitled(record(), 'device-2', NOW)).toBe(false);
    expect(entitled(record(), undefined, NOW)).toBe(false);
    expect(entitled(null, DEVICE, NOW)).toBe(false);
  });

  it('denies expired, not-yet-valid and over-long records', () => {
    expect(entitled(record({ expiresAt: NOW }), DEVICE, NOW)).toBe(false);
    expect(entitled(record({ issuedAt: NOW + 10 * 60_000, expiresAt: NOW + 20 * 60_000 }), DEVICE, NOW)).toBe(
      false,
    );
    expect(
      entitled(record({ issuedAt: NOW - 2 * ENTITLEMENT_MAX_MS, expiresAt: NOW + 60_000 }), DEVICE, NOW),
    ).toBe(false);
  });
});

describe('ConnectEntitlements', () => {
  it('stays restricted without the beta switch, whatever the file says', async () => {
    const { entitlements } = await issued(record(), { enabled: false });
    expect(entitlements.scope(DEVICE)).toBe('restricted');
  });

  it('reads the beta switch from the environment by default', async () => {
    const previous = process.env[CONNECT_BETA_ENV];
    const dataDir = await tempDir();
    await writeFile(path.join(dataDir, ENTITLEMENT_FILE), JSON.stringify(record()));
    try {
      process.env[CONNECT_BETA_ENV] = '1';
      const on = new ConnectEntitlements({ dataDir, now: () => NOW });
      await on.load();
      expect(on.scope(DEVICE)).toBe('parity');
      delete process.env[CONNECT_BETA_ENV];
      const off = new ConnectEntitlements({ dataDir, now: () => NOW });
      await off.load();
      expect(off.scope(DEVICE)).toBe('restricted');
    } finally {
      if (previous === undefined) delete process.env[CONNECT_BETA_ENV];
      else process.env[CONNECT_BETA_ENV] = previous;
    }
  });

  it('grants parity to the named device only', async () => {
    const { entitlements } = await issued(record());
    expect(entitlements.scope(DEVICE)).toBe('parity');
    expect(entitlements.scope('device-2')).toBe('restricted');
    expect(entitlements.scope(undefined)).toBe('restricted');
  });

  it('denies a missing, malformed, unknown or incomplete record', async () => {
    for (const contents of [
      undefined,
      'not json at all',
      { ...record(), version: 2 },
      { ...record(), account: '' },
      { ...record(), deviceId: 42 },
      { ...record(), issuedAt: 'soon' },
      { ...record(), expiresAt: NOW - 1 },
      [],
      null,
    ]) {
      const { entitlements } = await issued(contents as unknown);
      expect(entitlements.scope(DEVICE)).toBe('restricted');
    }
  });

  it('drops the widened scope when the entitlement expires while a socket stays open', async () => {
    let now = NOW;
    const { entitlements } = await issued(record(), { now: () => now });
    expect(entitlements.scope(DEVICE)).toBe('parity');
    now = NOW + 2 * 60 * 60_000;
    expect(entitlements.scope(DEVICE)).toBe('restricted');
  });

  it('drops the widened scope once the record is withdrawn', async () => {
    const { entitlements, dataDir } = await issued(record());
    expect(entitlements.scope(DEVICE)).toBe('parity');
    await rm(path.join(dataDir, ENTITLEMENT_FILE));
    await entitlements.load();
    expect(entitlements.scope(DEVICE)).toBe('restricted');
  });
});
