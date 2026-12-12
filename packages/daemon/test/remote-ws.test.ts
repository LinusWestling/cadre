import { readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { CLOSE } from '@aieditor/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RunningDaemon, startDaemon } from '../src/daemon.ts';
import { TEST_TOKEN as TOKEN, testConfig } from './support/context.ts';
import { tempDir } from './support/tmp.ts';
import { connect } from './support/ws.ts';

describe('pairing, device tokens and device limits over the real WebSocket', () => {
  let d: RunningDaemon;
  let dataDir: string;

  beforeAll(async () => {
    dataDir = await tempDir();
    d = await startDaemon(testConfig(dataDir));
  });
  afterAll(async () => {
    await d.stop();
    await rm(dataDir, { recursive: true, force: true });
  });

  /** Desktop starts pairing, the phone enters the code, the desktop confirms the words. */
  async function pairPhone(name = 'Phone') {
    const desk = await connect(d.url, { token: TOKEN });
    await desk.next();
    await desk.call('events.subscribe', {
      topics: ['pairing.pending', 'pairing.resolved', 'devices.changed'],
    });
    const code = (await desk.call('pairing.start')).result as { code: string; installUrl: string };
    expect(code.code).toMatch(/^\d{8}$/);
    expect(code.installUrl).toBe(`${d.url}/install`);
    expect(code.installUrl).not.toContain(code.code);

    const phone = await connect(d.url, {
      pairing: { code: code.code, deviceName: name, kind: 'installed-app' },
    });
    const pairing = await phone.next();
    expect(pairing).toMatchObject({ type: 'pairing' });
    expect(pairing.words).toHaveLength(3);
    const pending = (await desk.event('pairing.pending')).data as { pairingId: string; words: string[] };
    expect(pending.words).toEqual(pairing.words);
    expect(pending.pairingId).toBe(pairing.pairingId);

    expect((await desk.call('pairing.confirm', { pairingId: pending.pairingId, accept: true })).ok).toBe(
      true,
    );
    const welcome = await phone.next();
    expect(welcome).toMatchObject({ type: 'welcome', role: 'device' });
    expect(typeof welcome.deviceToken).toBe('string');
    return { desk, phone, token: welcome.deviceToken as string, deviceId: welcome.deviceId as string };
  }

  it('pairs a phone: code, word check, one-time token; stores only a hash (0600)', async () => {
    const { desk, phone, token, deviceId } = await pairPhone();
    const raw = await readFile(path.join(dataDir, 'devices.json'), 'utf8');
    expect(raw).not.toContain(token);
    expect(raw).toContain(deviceId);
    if (process.platform !== 'win32')
      expect((await stat(path.join(dataDir, 'devices.json'))).mode & 0o777).toBe(0o600);

    const again = await connect(d.url, { token });
    expect(await again.next()).toMatchObject({ type: 'welcome', role: 'device', deviceId });
    expect(again.events).toEqual([]);
    for (const c of [desk, phone, again]) c.ws.close();
  });

  it('a code is single use', async () => {
    const desk = await connect(d.url, { token: TOKEN });
    await desk.next();
    const { code } = (await desk.call('pairing.start')).result as { code: string };
    const a = await connect(d.url, { pairing: { code, deviceName: 'A', kind: 'browser' } });
    expect(await a.next()).toMatchObject({ type: 'pairing' });
    const b = await connect(d.url, { pairing: { code, deviceName: 'B', kind: 'browser' } });
    expect((await b.closed).code).toBe(CLOSE.unauthorized);
    await desk.call('pairing.cancel');
    expect((await a.closed).code).toBe(CLOSE.forbidden);
    desk.ws.close();
  });

  it('a desktop "they don’t match" refuses the phone', async () => {
    const desk = await connect(d.url, { token: TOKEN });
    await desk.next();
    await desk.call('events.subscribe', { topics: ['pairing.pending'] });
    const { code } = (await desk.call('pairing.start')).result as { code: string };
    const phone = await connect(d.url, { pairing: { code, deviceName: 'X', kind: 'browser' } });
    await phone.next();
    const { pairingId } = (await desk.event('pairing.pending')).data as { pairingId: string };
    await desk.call('pairing.confirm', { pairingId, accept: false });
    expect((await phone.closed).code).toBe(CLOSE.forbidden);
    desk.ws.close();
  });

  it('five wrong codes burn the code', async () => {
    const desk = await connect(d.url, { token: TOKEN });
    await desk.next();
    const { code } = (await desk.call('pairing.start')).result as { code: string };
    const wrong = code === '00000000' ? '11111111' : '00000000';
    for (let i = 0; i < 5; i++) {
      const p = await connect(
        d.url,
        { pairing: { code: wrong, deviceName: 'Mallory', kind: 'browser' } },
        { headers: { 'x-forwarded-for': `198.51.100.${i}` } },
      );
      expect((await p.closed).code).toBe(CLOSE.unauthorized);
    }
    const late = await connect(
      d.url,
      { pairing: { code, deviceName: 'Late', kind: 'browser' } },
      { headers: { 'x-forwarded-for': '198.51.100.99' } },
    );
    expect((await late.closed).code).toBe(CLOSE.unauthorized);
    desk.ws.close();
  });

  it('a phone can switch "Let agents approve Kimi" (D39) and only that; it is saved', async () => {
    const { phone } = await pairPhone('Kimi phone');
    expect(await phone.call('settings.set', { patch: { hub: { kimiAgentApproval: true } } })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    const on = await phone.call('hub.kimiAgentApproval.set', { enabled: true });
    expect(on).toMatchObject({ ok: true, result: { hub: { kimiAgentApproval: true } } });
    expect(d.ctx.settings.get().hub.kimiAgentApproval).toBe(true);
    await phone.call('hub.kimiAgentApproval.set', { enabled: false });
    expect(d.ctx.settings.get().hub.kimiAgentApproval).toBe(false);
  });

  it('does not expose a manual test push', async () => {
    const { desk } = await pairPhone('Push test phone');
    expect(await desk.call('push.test', {})).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
  });

  it('refuses desktop-only methods for a device and never sends it terminal or pairing topics', async () => {
    const { desk, phone } = await pairPhone('Topic phone');
    for (const method of [
      'pairing.start',
      'pairing.confirm',
      'devices.list',
      'devices.revoke',
      'remote.enable',
      'remote.disable',
      'remote.providers',
      'terminal.list',
      'terminal.open',
      'terminal.write',
      'settings.set',
      'repo.open',
      'git.stage',
      'fs.write',
      'preview.list',
      'preview.url',
      'preview.locate',
    ]) {
      const r = await phone.call(method, {});
      expect(r, method).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
    const sub = await phone.call('events.subscribe', {
      topics: [
        'terminal.data',
        'terminal.opened',
        'pairing.pending',
        'devices.changed',
        'remote.status',
        '*',
      ],
    });
    expect((sub.result as { topics: string[] }).topics.sort()).toEqual(['*', 'remote.status']);
    await desk.call('events.subscribe', { topics: ['terminal.data', 'remote.status'] });

    d.ctx.bus.emit('terminal.data', { terminalId: 't1', data: 'secret' });
    d.ctx.bus.emit('remote.status', { provider: null, state: 'off', connectedDevices: 1 });
    expect((await desk.event('terminal.data')).data).toMatchObject({ data: 'secret' });
    expect((await phone.event('remote.status')).topic).toBe('remote.status');
    expect(phone.events.find((e) => String(e.topic).startsWith('terminal.'))).toBeUndefined();

    expect(await phone.call('remote.status')).toMatchObject({ ok: true, result: { state: 'off' } });
    desk.ws.close();
    phone.ws.close();
  });

  it('revoke closes live sockets with 4410 and the token stops working', async () => {
    const { desk, phone, token, deviceId } = await pairPhone('Old tablet');
    const list = (await desk.call('devices.list')).result as Array<{ id: string; connected: boolean }>;
    expect(list.find((x) => x.id === deviceId)?.connected).toBe(true);
    expect(await desk.call('devices.revoke', { deviceId })).toMatchObject({ ok: true });
    expect((await phone.closed).code).toBe(CLOSE.revoked);
    const again = await connect(d.url, { token }, { headers: { 'x-forwarded-for': '203.0.113.7' } });
    expect((await again.closed).code).toBe(CLOSE.unauthorized);
    expect(await desk.call('devices.revoke', { deviceId })).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
    desk.ws.close();
  });

  it('a phone can unpair itself', async () => {
    const { desk, phone, token } = await pairPhone('Self');
    expect(await phone.call('devices.unpairSelf')).toMatchObject({ ok: true });
    expect((await phone.closed).code).toBe(CLOSE.revoked);
    const again = await connect(d.url, { token }, { headers: { 'x-forwarded-for': '203.0.113.8' } });
    expect((await again.closed).code).toBe(CLOSE.unauthorized);
    desk.ws.close();
  });

  it('rate-limits failed hellos per client with 4429', async () => {
    const hdr = { headers: { 'x-forwarded-for': '192.0.2.50' } };
    for (let i = 0; i < 5; i++) {
      const c = await connect(d.url, { token: `nope-${i}` }, hdr);
      expect((await c.closed).code).toBe(i < 4 ? CLOSE.unauthorized : CLOSE.rateLimited);
    }
    const blocked = await connect(
      d.url,
      { pairing: { code: '12345678', deviceName: 'x', kind: 'browser' } },
      hdr,
    );
    const c = await blocked.closed;
    expect(c.code).toBe(CLOSE.rateLimited);
    expect(c.reason).toMatch(/retry in \d+s/);
    // Another client is not affected.
    const desk = await connect(d.url, { token: TOKEN });
    expect(await desk.next()).toMatchObject({ type: 'welcome', role: 'desktop' });
    desk.ws.close();
  });

  it('accepts the desktop token only on a loopback Host', async () => {
    d.ctx.auth.policy.allowOrigin('https://studio-mac.tail1234.ts.net');
    const viaRemote = await connect(
      d.url,
      { token: TOKEN },
      { headers: { host: 'studio-mac.tail1234.ts.net', 'x-forwarded-for': '100.64.0.9' } },
    );
    expect((await viaRemote.closed).code).toBe(CLOSE.unauthorized);
    d.ctx.auth.policy.removeOrigin('https://studio-mac.tail1234.ts.net');
  });

  it('serves the manifest with no token in it', async () => {
    const r = await fetch(`${d.url}/manifest.webmanifest`);
    expect(r.headers.get('content-type')).toContain('manifest+json');
    const m = (await r.json()) as { start_url: string; display: string; id: string };
    expect(m).toMatchObject({ start_url: '/', display: 'standalone', id: '/' });
  });

  it('push: only devices subscribe, only to real push services', async () => {
    const { desk, phone } = await pairPhone('Push phone');
    const key = (await phone.call('push.vapidKey')).result as { publicKey: string };
    expect(Buffer.from(key.publicKey, 'base64url')).toHaveLength(65);
    const keys = { p256dh: key.publicKey, auth: 'AAAAAAAAAAAAAAAAAAAAAA' };
    expect(
      await phone.call('push.subscribe', { endpoint: 'https://169.254.169.254/latest', keys }),
    ).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    expect(
      await desk.call('push.subscribe', { endpoint: 'https://web.push.apple.com/abc', keys }),
    ).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    expect(
      await phone.call('push.subscribe', { endpoint: 'https://web.push.apple.com/abc', keys }),
    ).toMatchObject({
      ok: true,
    });
    expect(await phone.call('push.status')).toMatchObject({ result: { subscribed: true } });
    await phone.call('push.unsubscribe');
    expect(await phone.call('push.status')).toMatchObject({ result: { subscribed: false } });
    desk.ws.close();
    phone.ws.close();
  });
});
