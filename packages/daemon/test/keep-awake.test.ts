import { rm } from 'node:fs/promises';
import { envVar } from '@aieditor/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RunningDaemon, startDaemon } from '../src/daemon.ts';
import { SettingsStore } from '../src/modules/settings/store.ts';
import { TEST_TOKEN, testConfig } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';
import { rpcOnce } from './support/ws.ts';

describe('keep-awake signal to the host (D47)', () => {
  let d: RunningDaemon;
  let dataDir: string;
  const signals: boolean[] = [];
  const call = (method: string, params: unknown = {}) => rpcOnce(d.url, TEST_TOKEN, method, params);
  const state = async () => (await call('remote.status')).result.state as string;

  beforeAll(async () => {
    process.env[envVar('MOCK_REMOTE')] = '1';
    dataDir = await tempDir();
    // Remote access was on when the app last closed (or restarted for an update).
    const settings = new SettingsStore(dataDir);
    await settings.load();
    await settings.patch({ remote: { provider: 'tailscale' } });
    d = await startDaemon(testConfig(dataDir), { keepAwake: (on) => signals.push(on) });
  });
  afterAll(async () => {
    delete process.env[envVar('MOCK_REMOTE')];
    await d.stop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('asks once while the saved provider starts and runs, and releases on disable', async () => {
    await eventually(async () => (await state()) === 'on');
    expect(signals).toEqual([true]);
    await call('remote.disable');
    expect(signals).toEqual([true, false]);
  });

  it('releases when remote access fails to start', async () => {
    signals.length = 0;
    await call('remote.enable', { provider: 'cloudflare' }); // no hostname: the provider refuses
    await eventually(async () => (await state()) === 'error');
    expect(signals).toEqual([true, false]);
  });
});

describe('open-at-login signal to the host (D78)', () => {
  it('follows the remote access switch, not the tunnel state, and the user can turn it off', async () => {
    process.env[envVar('MOCK_REMOTE')] = '1';
    const dataDir = await tempDir();
    const settings = new SettingsStore(dataDir);
    await settings.load();
    await settings.patch({ remote: { provider: 'tailscale' } });
    const signals: boolean[] = [];
    const d = await startDaemon(testConfig(dataDir), {
      keepAwake: () => {},
      openAtLogin: (on) => signals.push(on),
    });
    const call = (method: string, params: unknown = {}) => rpcOnce(d.url, TEST_TOKEN, method, params);
    try {
      // Remote access was on when the app last closed: asked for at once, before any tunnel is up.
      expect(signals).toEqual([true]);
      // A tunnel that cannot start is still wanted back after a restart of the computer.
      await call('remote.enable', { provider: 'cloudflare' });
      await eventually(async () => (await call('remote.status')).result.state === 'error');
      expect(signals).toEqual([true]);
      await call('settings.set', { patch: { remote: { openAtLogin: false } } });
      expect(signals).toEqual([true, false]);
      await call('settings.set', { patch: { remote: { openAtLogin: true } } });
      await call('remote.disable');
      expect(signals).toEqual([true, false, true, false]);
    } finally {
      delete process.env[envVar('MOCK_REMOTE')];
      await d.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it('covers a phone paired through Connect, and waits for Connect before it says no', async () => {
    const dataDir = await tempDir();
    const signals: boolean[] = [];
    const d = await startDaemon(testConfig(dataDir), {
      keepAwake: () => {},
      openAtLogin: (on) => signals.push(on),
    });
    try {
      expect(signals).toEqual([]);
      d.ctx.bus.emit('connect.changed', { phones: 1 });
      expect(signals).toEqual([true]);
      d.ctx.bus.emit('connect.changed', { phones: 0 });
      expect(signals).toEqual([true, false]);
    } finally {
      await d.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
