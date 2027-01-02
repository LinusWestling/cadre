import type { PendingPairing } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { pairedDevices, pendingPairings, remoteStatus } from './data.ts';

it('drops words on disconnect and restores only still pending checks on reconnect', async () => {
  const api = new FakeApi();
  const waiting: PendingPairing = {
    pairingId: 'id',
    kind: 'installed-app',
    deviceName: 'Phone',
    words: ['one', 'two', 'three'],
    expiresAt: '',
  };
  api.answer('pairing.list', () => []);
  api.setState('open');
  const first = pendingPairings(api);
  const leave = first.subscribe(() => {});
  api.emit('pairing.pending', waiting);
  await flush();
  expect(first.getSnapshot().data).toEqual([waiting]);
  api.setState('offline');
  leave();
  expect(first.getSnapshot().data).toEqual([]);
  expect(api.listeners('pairing.pending')).toBe(0);
  const other = { ...waiting, pairingId: 'other', connect: true as const };
  api.answer('pairing.list', () => [waiting, other]);
  api.setState('open');
  const second = pendingPairings(api);
  const stop = second.subscribe(() => {});
  api.emit('pairing.resolved', { pairingId: 'id', outcome: 'expired' });
  await flush();
  expect(second.getSnapshot().data).toEqual([other]);
  stop();
});

it('shares the configured provider with setup and ignores a late status from before the error', async () => {
  const api = new FakeApi();
  api.answer('remote.status', () => ({ provider: null, state: 'off' as const, connectedDevices: 0 }));
  api.setState('open');
  const store = remoteStatus(api);
  const leave = store.subscribe(() => {});
  api.emit('remote.status', {
    provider: 'cloudflare',
    state: 'error',
    error: 'DNS failed',
    connectedDevices: 0,
  });
  await flush();
  leave();
  expect(remoteStatus(api).getSnapshot().data).toMatchObject({ provider: 'cloudflare', state: 'error' });
});

it('keeps a newer phone event when an old list arrives, including after reopening', async () => {
  const api = new FakeApi();
  api.answer('devices.list', () => []);
  api.setState('open');
  const store = pairedDevices(api);
  const leave = store.subscribe(() => {});
  const phone = {
    id: 'one',
    name: 'Android phone',
    kind: 'installed-app' as const,
    createdAt: '',
    connected: true,
    push: true,
    notificationsAllowed: true,
  };
  api.emit('devices.changed', [phone]);
  await flush();
  expect(store.getSnapshot().data).toEqual([phone]);
  leave();
  expect(api.listeners('devices.changed')).toBe(0);
  const stop = pairedDevices(api).subscribe(() => {});
  await flush();
  expect(pairedDevices(api).getSnapshot().data).toEqual([]);
  stop();
});
