import { rm } from 'node:fs/promises';
import { envVar, type RemoteStatus } from '@aieditor/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type RunningDaemon, startDaemon } from '../src/daemon.ts';
import { FAKE_TS_HOST } from '../src/modules/remote/fake.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';
import { rpcOnce } from './support/ws.ts';

describe('remote service with the mock CLIs (MOCK_REMOTE=1)', () => {
  let d: RunningDaemon;
  let dataDir: string;
  const statuses: RemoteStatus[] = [];

  beforeAll(async () => {
    process.env[envVar('MOCK_REMOTE')] = '1';
    dataDir = await tempDir();
    d = await startDaemon({
      host: '127.0.0.1',
      port: 0,
      desktopToken: 'x',
      dataDir,
      uiDir: null,
      dev: true,
      allowedOrigins: [],
      version: '0',
      quiet: true,
    });
    d.ctx.bus.onAny((t, data) => t === 'remote.status' && statuses.push(data as RemoteStatus));
  });
  afterAll(async () => {
    delete process.env[envVar('MOCK_REMOTE')];
    await d.stop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('enables Tailscale: on, origin allowed, preview on its own port; disable removes the origin', async () => {
    const ws = await import('ws');
    const sock = new ws.default(`${d.url.replace('http', 'ws')}/ws`);
    const frames: Array<Record<string, unknown>> = [];
    const next = () =>
      new Promise<Record<string, unknown>>((resolve) => {
        const f = frames.shift();
        if (f) return resolve(f);
        sock.once('message', (raw) => resolve(JSON.parse(raw.toString())));
      });
    await new Promise((r) => sock.once('open', r));
    sock.send(JSON.stringify({ type: 'hello', protocol: 1, token: 'x' }));
    await next();
    let id = 0;
    const call = async (method: string, params: unknown = {}) => {
      sock.send(JSON.stringify({ type: 'req', id: ++id, method, params }));
      return next();
    };
    const providers = (await call('remote.providers')).result as Array<{ id: string; installed: boolean }>;
    expect(providers.map((p) => [p.id, p.installed])).toEqual([
      ['tailscale', true],
      ['cloudflare', true],
    ]);
    d.ctx.remote.setPreviewPort(5199);
    expect(await call('remote.enable', { provider: 'tailscale' })).toMatchObject({
      ok: true,
      result: { state: 'starting', provider: 'tailscale' },
    });
    await new Promise((r) => setTimeout(r, 50));
    const on = statuses.at(-1);
    expect(on).toMatchObject({
      state: 'on',
      appUrl: `https://${FAKE_TS_HOST}`,
      previewUrl: `https://${FAKE_TS_HOST}:8443`,
    });
    expect(on?.warning).toMatch(/Certificate Transparency/);
    expect(d.ctx.auth.policy.hostOk(FAKE_TS_HOST)).toBe(true);
    expect(d.ctx.auth.policy.originOk(`https://${FAKE_TS_HOST}`)).toBe(true);
    // The preview origin is never allowed to open the app's WebSocket.
    expect(d.ctx.auth.policy.originOk(`https://${FAKE_TS_HOST}:8443`)).toBe(false);
    expect(d.ctx.remote.previewOrigin).toBe(`https://${FAKE_TS_HOST}:8443`);
    expect(d.ctx.settings.get().remote).toEqual({ provider: 'tailscale' });

    const code = (await call('pairing.start')).result as { installUrl: string };
    expect(code.installUrl).toBe(`https://${FAKE_TS_HOST}/install`);

    expect(await call('remote.disable')).toMatchObject({ result: { state: 'off', provider: null } });
    expect(d.ctx.settings.get().remote).toEqual({ provider: null, lastProvider: 'tailscale' });
    expect(d.ctx.auth.policy.hostOk(FAKE_TS_HOST)).toBe(false);
    expect(d.ctx.remote.previewOrigin).toBeNull();
    sock.close();
  });

  it('starts remote teardown while session shutdown is still running', async () => {
    expect(await rpcOnce(d.url, 'x', 'remote.enable', { provider: 'tailscale' })).toMatchObject({ ok: true });
    const origin = `https://${FAKE_TS_HOST}`;
    await eventually(() => d.ctx.auth.policy.originOk(origin));

    let finishSessions = () => {};
    const sessionsDone = new Promise<void>((resolve) => {
      finishSessions = resolve;
    });
    const stopSessions = vi.spyOn(d.ctx.sessions, 'stopAll').mockReturnValue(sessionsDone);
    const stopping = d.stop();
    try {
      expect(stopSessions).toHaveBeenCalled();
      expect(d.ctx.auth.policy.originOk(origin)).toBe(false);
      expect(d.ctx.remote.previewOrigin).toBeNull();
    } finally {
      finishSessions();
      await stopping;
      stopSessions.mockRestore();
    }
  });
});
