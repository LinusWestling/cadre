import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RemoteProviderInfo, RemoteStatus } from '@aieditor/shared';
import { PROTOCOL_VERSION } from '@aieditor/shared';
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
  it('publishes the saved settings after enable and disable and clears only an explicitly removed email', async () => {
    const { svc, ctx } = await service(provider(0).p);
    const changes: unknown[] = [];
    ctx.bus.onAny((topic, data) => topic === 'settings.changed' && changes.push(data));
    await svc.enable('cloudflare', 'code.example.com', 'user@example.com');
    expect(changes).toEqual([ctx.settings.get()]);
    await svc.disable();
    expect(changes[1]).toEqual(ctx.settings.get());
    expect(changes[1]).toMatchObject({ remote: { provider: null, lastProvider: 'cloudflare' } });
    await svc.enable('cloudflare');
    expect(ctx.settings.get().remote.accessEmail).toBe('user@example.com');
    await svc.enable('cloudflare', 'code.example.com', null);
    expect(ctx.settings.get().remote).not.toHaveProperty('accessEmail');
    expect(changes[3]).toEqual(ctx.settings.get());
    await expect(svc.enable('cloudflare', 'code.example.com', 'bad email')).rejects.toThrow();
    expect(changes).toHaveLength(4);
  });

  it('keeps the failed setup step for a thrown error and an early tunnel exit', async () => {
    for (const early of [false, true]) {
      const { svc } = await service({
        ...provider(0).p,
        start: async (o) => {
          o.onStep('dns');
          if (!early) throw new ProviderError('DNS failed');
          o.onFailure('DNS failed');
          return { appUrl: 'https://code.example.com' };
        },
      });
      await svc.enable('cloudflare', 'code.example.com');
      await svc.started(4321);
      await svc.settled;
      expect(svc.status()).toMatchObject({ state: 'error', step: 'dns', error: 'DNS failed' });
      await svc.stop();
    }
  });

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

  it('shows a page the user must open during a retry, and keeps the error until it works', async () => {
    let starts = 0;
    let finish = () => {};
    const ts: RemoteProvider = {
      id: 'tailscale',
      detect: async (): Promise<RemoteProviderInfo> => ({ id: 'tailscale', installed: true, ready: true }),
      start: async (o) => {
        starts += 1;
        if (starts === 1) {
          o.onStep('login');
          throw new ProviderError('Tailscale is not running');
        }
        o.onStep('serve', 'https://login.tailscale.com/consent');
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return { appUrl: 'https://mac.example.ts.net' };
      },
      stop: async () => {},
    };
    const { svc } = await service(ts);
    await svc.started(4321);
    await eventually(() => svc.status().actionUrl === 'https://login.tailscale.com/consent', {
      what: 'the consent link of the retry',
    });
    expect(svc.status()).toMatchObject({ state: 'error', step: 'login' });
    finish();
    await eventually(() => svc.status().state === 'on');
  });

  it('a provider that fails while its start is still running is retried once that start has ended', async () => {
    let starts = 0;
    let running = 0;
    let overlapped = false;
    const ts: RemoteProvider = {
      id: 'tailscale',
      detect: async (): Promise<RemoteProviderInfo> => ({ id: 'tailscale', installed: true, ready: true }),
      start: async (o) => {
        starts += 1;
        running += 1;
        if (running > 1) overlapped = true;
        if (starts === 1) {
          o.onFailure('tunnel dropped');
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
        running -= 1;
        return { appUrl: 'https://mac.example.ts.net' };
      },
      stop: async () => {},
    };
    const { svc, statuses } = await service(ts);
    await svc.started(4321);
    await eventually(() => starts === 2 && svc.status().state === 'on', { what: 'the second start' });
    expect(overlapped).toBe(false);
    // The first start returned after its provider had already failed: it never counted as on.
    const firstOn = statuses.findIndex((s) => s.state === 'on');
    expect(statuses.slice(0, firstOn).some((s) => s.error === 'tunnel dropped')).toBe(true);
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
  async function server(pingMs = 30) {
    const { ctx, router, bus } = await testContext();
    const ws = new WsServer({
      router,
      bus,
      log: ctx.log,
      auth: ctx.auth,
      desktopToken: 'secret',
      appInfo: () => ({}) as never,
      pingMs,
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
      sock.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL_VERSION, token: 'secret' }));
      await new Promise((resolve) => sock.once('message', resolve));
      return sock;
    };
    return { ws, connect, bus };
  }

  it('drops a client that has stopped reading once too much is queued for it', async () => {
    const { ws, connect, bus } = await server(60_000);
    const stuck = await connect(true);
    const reader = await connect(true);
    for (const sock of [stuck, reader]) {
      sock.send(
        JSON.stringify({ type: 'req', id: 1, method: 'events.subscribe', params: { topics: ['*'] } }),
      );
      await new Promise((resolve) => sock.once('message', resolve));
    }
    // The stuck client's socket no longer takes bytes, like a frozen phone behind a proxy.
    (stuck as unknown as { _socket: { pause(): void } })._socket.pause();
    const big = 'x'.repeat(1024 * 1024);
    for (let i = 0; i < 40 && ws.clientCount === 2; i++) {
      bus.emit('toast' as never, { text: big } as never);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await eventually(() => ws.clientCount === 1, { what: 'the stuck client to be dropped' });
    expect(reader.readyState).toBe(WebSocket.OPEN);
  });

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
