import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type ConnectVaultRequest, connectProtocol } from '@aieditor/shared';
import { expect, it, onTestFinished, vi } from 'vitest';
import { betaAccount } from '../src/betaAccount.ts';
import { desktopBeta } from '../src/connectBeta.ts';
import { type DesktopBetaHost, registerRemote } from '../src/modules/remote/index.ts';
import { device, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';

it('rejects a Connect peer redeeming a self-managed invite without burning it', async () => {
  const { ctx, router, call } = await testContext();
  registerRemote(router, ctx);
  const r = await call('pairing.start');
  if (!r.ok) throw Error();
  const req = {
    code: (r.result as { code: string }).code,
    deviceName: 'phone',
    kind: 'installed-app' as const,
  };
  expect(await ctx.auth.devices.pair({ ...req, peer: { key: 'connect', connectPeer: 'x' } })).toBeNull();
  const direct = await ctx.auth.devices.pair({ ...req, peer: { key: 'direct' } });
  expect(direct).not.toBeNull();
  direct?.abandon();
  expect(await call('connect.enrollment', { action: 'status' })).toEqual({ ok: true, result: null });
  expect(await call('connect.enrollment', { action: 'status' }, device)).toMatchObject({
    ok: false,
    error: { code: 'forbidden' },
  });
});

async function setup() {
  const { ctx, router, call } = await testContext();
  const { generateIdentity } = await connectProtocol();
  const phone = await generateIdentity();
  const removed = new AbortController();
  const invite = crypto.randomUUID();
  const invitation = `${invite}:${phone.id}`;
  let saved: string | null = null;
  const host = {
    desktop: {
      account: 'manual',
      claim: (route: string) => route === invite,
      revoked: () => removed.signal,
      revoke: () => removed.abort(),
      grant: async () => null,
    },
    vault: {
      read: async () => saved,
      write: async (value: string | null) => {
        saved = value;
      },
    },
    open: vi.fn(() => {
      throw Error('unexpected dial');
    }),
  } satisfies DesktopBetaHost;
  const stop = registerRemote(router, ctx, { beta: { host, accept: vi.fn() } });
  onTestFinished(async () => {
    for (const hook of ctx.onStop) await hook();
  });
  const link = () => call('connect.enrollment', { action: 'link', invitation });
  const status = () => call('connect.enrollment', { action: 'status' });
  return { host, link, status, stop, removed, ctx, call, phone, saved: () => saved };
}

it('limits a Connect code to the invited peer and rejects competing, duplicate and cancelled attempts', async () => {
  const { link, status, call, ctx, phone, removed, saved } = await setup();
  expect(await link()).toMatchObject({ ok: true, result: { state: 'waiting' } });
  expect(await link()).toMatchObject({ ok: false });
  const result = await call('pairing.start', { connect: true });
  if (!result.ok) throw Error();
  const pair = (connectPeer?: string) =>
    ctx.auth.devices.pair({
      peer: { connectPeer, key: 'test' },
      deviceName: 'phone',
      kind: 'installed-app',
      code: (result.result as { code: string }).code,
    });
  expect(await pair()).toBeNull();
  expect(await pair('wrong')).toBeNull();
  const pending = await pair(phone.id);
  expect(pending).not.toBeNull();
  expect(await pair(phone.id)).toBeNull();
  await call('pairing.cancel');
  expect(await call('pairing.confirm', { pairingId: pending!.pairingId, accept: true })).toMatchObject({
    ok: true,
  });
  const credentials = await pending?.result;
  expect(credentials).toBeTruthy();
  expect(await status()).toMatchObject({ result: { state: 'paired' } });
  expect(await call('pairing.start', { connect: true })).toMatchObject({ ok: false });
  await call('devices.revoke', { deviceId: credentials!.deviceId });
  expect(await status()).toMatchObject({ result: { state: 'off' } });
  expect(await ctx.auth.devices.verify(credentials!.token, phone.id)).toBeNull();
  expect(removed.signal.aborted).toBe(true);
  expect(saved()).toBeNull();
});

it('cancels a late desktop grant on revoke and denies activation on a failed sealed write', async () => {
  const { host, link, removed, status } = await setup();
  let resolve!: (grant: string) => void;
  let signal: AbortSignal | undefined;
  const grant = new Promise<string>((done) => {
    resolve = done;
  });
  (host as DesktopBetaHost).desktop.grant = async (_, s) => {
    signal = s;
    return { grant: await grant, expiresAt: Date.now() + 60_000 };
  };
  expect(await link()).toMatchObject({ ok: true });
  await eventually(() => signal);
  removed.abort();
  resolve('late');
  expect(await status()).toMatchObject({ result: { state: 'off' } });
  expect(signal?.aborted).toBe(true);
  expect(host.open).not.toHaveBeenCalled();
  const other = await setup();
  other.host.vault.write = async () => {
    throw Error('private storage detail');
  };
  expect(await other.link()).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(other.removed.signal.aborted).toBe(true);
  expect(other.host.open).not.toHaveBeenCalled();
});

it('never starts a link if shutdown interrupts the vault write', async () => {
  const { host, link, stop, removed } = await setup();
  let finish!: () => void;
  const saving = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  host.vault.write = saving;
  const pending = link();
  await eventually(() => saving.mock.calls.length > 0);
  const stopping = stop();
  finish();
  await stopping;
  expect(await pending).toMatchObject({ ok: false });
  expect(removed.signal.aborted).toBe(true);
  expect(host.open).not.toHaveBeenCalled();
});

it('releases a claim acknowledged during shutdown without saving or starting a link', async () => {
  const { host, link, stop, removed, saved } = await setup();
  let finish!: (claimed: boolean) => void;
  const claim = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  (host as DesktopBetaHost).desktop.claim = claim;
  const pending = link();
  await eventually(() => claim.mock.calls.length > 0);
  const stopping = stop();
  finish(true);
  await stopping;
  expect(await pending).toMatchObject({ ok: false });
  expect(removed.signal.aborted).toBe(true);
  expect(saved()).toBeNull();
  expect(host.open).not.toHaveBeenCalled();
});

it('does not request storage without a trusted host and only saves a sealed reply', async () => {
  const dir = await tempDir();
  let receive!: (event: { data: unknown }) => void;
  const port = {
    on: vi.fn((_ev: string, cb: typeof receive) => {
      receive = cb;
    }),
    postMessage: ({ id, operation }: ConnectVaultRequest) => {
      receive({ data: { type: 'connect.vault.reply', id: 'late', value: 'other' } });
      receive({
        data: { type: 'connect.vault.reply', id, value: operation === 'seal' ? 'ciphertext' : 'simulated' },
      });
    },
  };
  expect(desktopBeta(port, dir)).toBeUndefined();
  expect(port.on).not.toHaveBeenCalled();
  const { host } = await setup();
  const vault = desktopBeta(port, dir, host)!.vault;
  await vault.write('simulated');
  expect((await readFile(join(dir, 'connect-beta.json'), 'utf8')).trim()).toEqual('"ciphertext"');
  expect(await vault.read()).toBe('simulated');
  await vault.write(null);
  expect(await vault.read()).toBeNull();
});

it('cancels the invitation and outstanding word check when a waiting desktop stops', async () => {
  const { ctx, link, call, phone, removed, stop } = await setup();
  await link();
  const result = await call('pairing.start', { connect: true });
  if (!result.ok) throw Error();
  const pending = await ctx.auth.devices.pair({
    peer: { connectPeer: phone.id, key: 'connect' },
    deviceName: 'phone',
    kind: 'installed-app',
    code: (result.result as { code: string }).code,
  });
  expect(pending).not.toBeNull();
  await stop();
  expect(removed.signal.aborted).toBe(true);
  expect(await pending?.result).toBeNull();
  expect(await call('pairing.confirm', { pairingId: pending!.pairingId, accept: true })).toMatchObject({
    ok: false,
  });
});

it('passes the authoritative deadline through and restarts a settled denial without repinning', async () => {
  const transport = await import('../src/server/connect.ts');
  const restart = vi.fn();
  const start = vi.spyOn(transport, 'startConnect').mockReturnValue(Object.assign(vi.fn(), { restart }));
  onTestFinished(() => {
    start.mockRestore();
  });
  const { link, host, status, call, phone } = await setup();
  await link();
  const controller = new AbortController();
  const credentials = start.mock.calls[0]![0].credentials;
  expect(await credentials(controller.signal)).toBeNull();
  expect(await status()).toMatchObject({ result: { needsAccess: true } });
  const expiresAt = Date.now() + 360_000;
  (host as DesktopBetaHost).desktop.grant = async () => ({ grant: 'renewed', expiresAt });
  await call('connect.enrollment', { action: 'restart' });
  expect(restart).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledOnce();
  expect(await credentials(controller.signal)).toMatchObject({ grant: 'renewed', expiresAt, peer: phone.id });
  expect(await status()).toMatchObject({ result: { needsAccess: false } });
});

async function pairedBeta() {
  const transport = await import('../src/server/connect.ts');
  const start = vi
    .spyOn(transport, 'startConnect')
    .mockReturnValue(Object.assign(vi.fn(), { restart: vi.fn() }));
  onTestFinished(() => {
    start.mockRestore();
  });
  const { ctx, call, link, host, phone, status, saved } = await setup();
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ ok: true }));
  (host as DesktopBetaHost).desktop = betaAccount(
    { account: crypto.randomUUID(), session: 'a'.repeat(43) },
    request,
  );
  expect(await link()).toMatchObject({ ok: true, result: { state: 'waiting' } });
  const result = await call('pairing.start', { connect: true });
  if (!result.ok) throw Error();
  const pending = await ctx.auth.devices.pair({
    code: (result.result as { code: string }).code,
    deviceName: 'phone',
    kind: 'installed-app',
    peer: { key: 'test', connectPeer: phone.id },
  });
  await call('pairing.confirm', { pairingId: pending!.pairingId, accept: true });
  const credentials = await pending!.result;
  expect(credentials).toBeTruthy();
  const verify = () => ctx.auth.devices.verify(credentials!.token, phone.id);
  const grant = () => start.mock.calls[0]![0].credentials(new AbortController().signal);
  return { call, status, saved, request, grant, verify };
}

it('preserves a paired device after grant loss and retires it only on a permanent response', async () => {
  const { request, grant, verify, status, saved } = await pairedBeta();
  request.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await grant()).toBeNull();
  expect(await status()).toMatchObject({ result: { state: 'paired', needsAccess: true } });
  request.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(grant()).rejects.toThrow('Connect beta grant failed.');
  expect(saved()).not.toBeNull();
  expect(await verify()).not.toBeNull();

  request.mockResolvedValueOnce(new Response(null, { status: 410 }));
  expect(await grant()).toBeNull();
  expect(await status()).toMatchObject({ result: { state: 'off' } });
  expect(await verify()).toBeNull();
  expect(saved()).toBeNull();
  expect(request).toHaveBeenCalledTimes(4);
});

it('drops device authority before remote revoke completes and keeps route cleanup retryable', async () => {
  const { call, status, saved, request, verify } = await pairedBeta();
  let finish!: (response: Response) => void;
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const removing = call('connect.enrollment', { action: 'remove' });
  await eventually(() => request.mock.calls.length === 2);
  expect(await verify()).toBeNull();
  finish(new Response(null, { status: 503 }));
  expect(await removing).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(await status()).toMatchObject({ result: { state: 'unavailable' } });
  expect(saved()).not.toBeNull();
  request.mockResolvedValueOnce(new Response(null, { status: 410 }));
  expect(await call('connect.enrollment', { action: 'remove' })).toMatchObject({
    result: { state: 'off' },
  });
  expect(saved()).toBeNull();
});

it('allows local removal after the beta session is invalidated', async () => {
  const { call, saved, request, verify } = await pairedBeta();
  request.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await call('connect.enrollment', { action: 'remove' })).toMatchObject({
    result: { state: 'off' },
  });
  expect(await verify()).toBeNull();
  expect(saved()).toBeNull();
});
