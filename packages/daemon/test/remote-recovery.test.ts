import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RemoteProviderInfo, RemoteStatus } from '@aieditor/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { ProviderError, type RemoteProvider, type StartOptions } from '../src/modules/remote/provider.ts';
import { RemoteService } from '../src/modules/remote/service.ts';
import { WsServer } from '../src/server/ws.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A provider whose first `failures` starts fail, as Tailscale does before it is up after a reboot. */
function provider(failures: number) {
  let starts = 0;
  let opts: StartOptions | undefined;
  const p: RemoteProvider = {
    id: 'tailscale',
    detect: async (): Promise<RemoteProviderInfo> => ({ id: 'tailscale', installed: true, ready: true }),
    start: async (o) => {
      starts += 1;
      opts = o;
      if (starts <= failures) throw new ProviderError('Tailscale is not running');
      return { appUrl: 'https://mac.example.ts.net' };
    },
    stop: async () => {},
  };
  return { p, starts: () => starts, fail: (error: string) => opts?.onFailure(error) };
}

async function service(tailscale: RemoteProvider) {
  const { ctx, bus } = await testContext();
  const statuses: RemoteStatus[] = [];
  bus.onAny((topic, data) => topic === 'remote.status' && statuses.push(data as RemoteStatus));
  const svc = new RemoteService(ctx, { tailscale, cloudflare: tailscale }, [10]);
  cleanups.push(() => svc.stop());
  await ctx.settings.patch({ remote: { provider: 'tailscale' } });
  return { svc, statuses, ctx };
}

describe('remote access keeps itself up', () => {
  it('tries again when the provider is not ready at launch, until it is on', async () => {
    const ts = provider(2);
    const { svc, statuses } = await service(ts.p);
    await svc.started(4321);
    await eventually(() => svc.status().state === 'on', { what: 'remote access to come up' });
    expect(ts.starts()).toBe(3);
    expect(statuses.some((s) => s.state === 'error' && s.error === 'Tailscale is not running')).toBe(true);
    expect(svc.appOrigin).toBe('https://mac.example.ts.net');
  });

  it('starts the provider again after it stopped while on', async () => {
    const ts = provider(0);
    const { svc } = await service(ts.p);
    await svc.started(4321);
    await eventually(() => svc.status().state === 'on');
    ts.fail('tailscale serve stopped');
    expect(svc.status()).toMatchObject({ state: 'error', error: 'tailscale serve stopped' });
    await eventually(() => svc.status().state === 'on', { what: 'remote access to come back' });
    expect(ts.starts()).toBe(2);
  });

  it('stops trying once remote access is turned off', async () => {
    const ts = provider(99);
    const { svc } = await service(ts.p);
    await svc.started(4321);
    await eventually(() => ts.starts() >= 2);
    await svc.disable();
    const seen = ts.starts();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(ts.starts()).toBe(seen);
    expect(svc.status().state).toBe('off');
  });
});

describe('websocket liveness', () => {
  async function server() {
    const { ctx, router, bus } = await testContext();
    const ws = new WsServer({
      router,
      bus,
      log: ctx.log,
      auth: ctx.auth,
      desktopToken: 'secret',
      appInfo: () => ({}) as never,
      pingMs: 30,
    });
    const http = createServer();
    http.on('upgrade', (req, socket, head) => ws.handleUpgrade(req, socket, head));
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => {
      ws.close();
      http.close();
    });
    const port = (http.address() as AddressInfo).port;
    ctx.auth.policy.allowLoopback(port);
    const url = `ws://127.0.0.1:${port}/ws`;
    const connect = async (autoPong: boolean) => {
      const sock = new WebSocket(url, { autoPong });
      cleanups.push(() => sock.terminate());
      await new Promise((resolve, reject) => {
        sock.once('open', resolve);
        sock.once('error', reject);
      });
      sock.send(JSON.stringify({ type: 'hello', protocol: 1, token: 'secret' }));
      await new Promise((resolve) => sock.once('message', resolve));
      return sock;
    };
    return { ws, connect };
  }

  it('drops a client that stops answering pings and keeps one that answers', async () => {
    const { ws, connect } = await server();
    const live = await connect(true);
    await connect(false);
    expect(ws.clientCount).toBe(2);
    await eventually(() => ws.clientCount === 1, { what: 'the silent client to be dropped' });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(ws.clientCount).toBe(1);
    expect(live.readyState).toBe(WebSocket.OPEN);
  });
});
