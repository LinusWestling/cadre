import { readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  CLOSE,
  DEFAULT_PUSH_RELAY_URL,
  envVar,
  type NativeAttention,
  type PairingInvitation,
} from '@aieditor/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as jsonFile from '../src/core/jsonFile.ts';
import { type RunningDaemon, startDaemon } from '../src/daemon.ts';
import { TEST_TOKEN as TOKEN, testConfig } from './support/context.ts';
import { eventually } from './support/eventually.ts';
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

  /** Desktop starts pairing, the phone scans the QR, the desktop confirms the words. */
  async function pairPhone(name = 'Phone') {
    const desk = await connect(d.url, { token: TOKEN });
    await desk.next();
    await desk.call('events.subscribe', {
      topics: ['pairing.pending', 'pairing.resolved', 'devices.changed'],
    });
    const qr = new URL(((await desk.call('pairing.start')).result as PairingInvitation).qr!);
    const secret = qr.searchParams.get('secret')!;
    // Exactly what installed iPhone builds read.
    expect(qr.href).toBe(`cadre://pair?v=1&secret=${secret}&host=${encodeURIComponent(d.url)}`);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{22}$/);

    const phone = await connect(d.url, { pairing: { secret, deviceName: name, kind: 'installed-app' } });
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

  const typedCode = async (desk: Awaited<ReturnType<typeof connect>>) =>
    ((await desk.call('pairing.start', { typed: true })).result as PairingInvitation).typed!.code;

  it('takes the secret of the QR once, and never a typed code in its place', async () => {
    const desk = await connect(d.url, { token: TOKEN });
    await desk.next();
    const invitation = (await desk.call('pairing.start')).result as PairingInvitation;
    expect(invitation.typed).toBeUndefined();
    const secret = new URL(invitation.qr!).searchParams.get('secret')!;
    const attempt = (pairing: { code?: string; secret?: string }, from: number) =>
      connect(
        d.url,
        { pairing: { ...pairing, deviceName: 'P', kind: 'installed-app' } },
        { headers: { 'x-forwarded-for': `203.0.113.${from}` } },
      );
    for (const [i, wrong] of [
      { code: secret },
      { code: '' },
      { secret: '' },
      { secret: `${secret}A` },
    ].entries())
      expect((await (await attempt(wrong, i)).closed).code).toBe(CLOSE.unauthorized);
    const first = await attempt({ secret }, 10);
    expect(await first.next()).toMatchObject({ type: 'pairing' });
    expect((await (await attempt({ secret }, 11)).closed).code).toBe(CLOSE.unauthorized);

    // Asking for a typed code ends the QR, and the other way around.
    const unused = (await desk.call('pairing.start')).result as PairingInvitation;
    const code = await typedCode(desk);
    const replaced = new URL(unused.qr!).searchParams.get('secret')!;
    expect((await (await attempt({ secret: replaced }, 12)).closed).code).toBe(CLOSE.unauthorized);
    expect((await (await attempt({ secret: code }, 14)).closed).code).toBe(CLOSE.unauthorized);
    await desk.call('pairing.start');
    expect((await (await attempt({ code }, 13)).closed).code).toBe(CLOSE.unauthorized);
    await desk.call('pairing.cancel');
    desk.ws.close();
  });

  it('pairs a phone: QR, word check, one-time token; stores only a hash (0600)', async () => {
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

  it('sends only connector summary metadata to a paired phone, including live changes', async () => {
    const { desk, phone } = await pairPhone('Integrations summary');
    try {
      await desk.call('events.subscribe', { topics: ['connectors.changed'] });
      await phone.call('events.subscribe', { topics: ['connectors.changed'] });
      const connector = {
        name: 'phone-summary-test',
        enabled: false,
        transport: 'stdio',
        command: 'my-server',
        args: ['secret-argument'],
        env: { TOKEN: 'secret-token' },
      };
      expect(await desk.call('connectors.save', { connector })).toMatchObject({ ok: true });
      expect(await desk.event('connectors.changed')).toMatchObject({ data: [{ args: ['secret-argument'] }] });
      const event = await phone.event('connectors.changed');
      const list = await phone.call('connectors.list');
      expect(event.data).toEqual(list.result);
      expect(event.data).toContainEqual({
        name: 'phone-summary-test',
        enabled: false,
        transport: 'stdio',
        env: [],
        headers: [],
      });
      expect(JSON.stringify(event)).not.toMatch(/secret-|my-server|TOKEN/);
      expect(await phone.call('agents.mcpImport')).toMatchObject({ error: { code: 'forbidden' } });
    } finally {
      const list = await desk.call('connectors.list');
      const connector = (list.result as { name: string; revision: string }[] | undefined)?.find(
        (c) => c.name === 'phone-summary-test',
      );
      if (connector)
        await desk.call('connectors.remove', { name: connector.name, revision: connector.revision });
      desk.close();
      phone.close();
    }
  });

  it('validates, isolates and persists notification preferences per paired device', async () => {
    const a = await pairPhone('A');
    const b = await pairPhone('B');
    const get = 'devices.notificationPreferences.get';
    const set = 'devices.notificationPreferences.set';
    const defaults = {
      standard: { approval: true, approvalOnLockScreen: true, finished: true, usageLimit: true },
      visual: { liveProgress: false, runningOnLockScreen: false, followedSessions: [] },
    };
    expect(await a.phone.call(get)).toMatchObject({ ok: true, result: defaults });
    expect(await a.desk.call(get)).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    expect(await a.desk.call(set, defaults)).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    for (const invalid of [
      { standard: { approval: 'no' } },
      { visual: { followedSessions: [42] } },
      { deviceId: b.deviceId },
    ]) {
      expect(await a.phone.call(set, invalid)).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    }
    const preferences = {
      standard: { ...defaults.standard, approvalOnLockScreen: false },
      visual: { ...defaults.visual, liveProgress: true, followedSessions: ['session-a'] },
    };
    expect(
      await a.phone.call(set, {
        standard: { approvalOnLockScreen: false },
        visual: { liveProgress: true, followedSessions: ['session-a'] },
      }),
    ).toMatchObject({ ok: true, result: preferences });
    expect(await b.phone.call(get)).toMatchObject({ ok: true, result: defaults });

    for (const c of [a.desk, a.phone, b.desk, b.phone]) c.ws.close();
    await d.stop();
    d = await startDaemon(testConfig(dataDir));
    const again = await connect(d.url, { token: a.token });
    try {
      await again.next();
      expect(await again.call(get)).toMatchObject({ ok: true, result: preferences });
    } finally {
      again.ws.close();
    }
  });

  it('a code is single use', async () => {
    const desk = await connect(d.url, { token: TOKEN });
    await desk.next();
    const code = await typedCode(desk);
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
    const code = await typedCode(desk);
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
    const code = await typedCode(desk);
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

  it('answers the mock Claude trust dialog from a paired device without terminal access', async () => {
    const { desk, phone, token } = await pairPhone('Claude phone');
    const folder = await tempDir();
    vi.stubEnv(envVar('MOCK_AGENTS'), '1');
    vi.stubEnv('MOCK_TRUST', '0');
    vi.stubEnv('MOCK_STATE_DIR', await tempDir());
    try {
      const repo = await desk.call('repo.open', { path: folder, folder: true });
      const repoId = (repo.result as { id: string }).id;
      await phone.call('events.subscribe', { topics: ['native.attention'] });
      const created = await phone.call('session.create', {
        repoId,
        provider: 'claude',
        backend: 'claude-native',
        worktree: 'main',
      });
      expect(created).toMatchObject({ ok: true });
      const sessionId = (created.result as { id: string }).id;
      const prompt = await eventually(() =>
        phone.events
          .filter((e) => e.topic === 'native.attention')
          .map((e) => e.data as NativeAttention)
          .find((a) => a.sessionId === sessionId && a.dialog?.reply),
      );
      expect(prompt.dialog?.title).toMatch(/trust/i);
      phone.ws.close();
      const resumed = await connect(d.url, { token });
      try {
        expect(await resumed.next()).toMatchObject({ role: 'device' });
        const read = async () =>
          (await resumed.call('native.attention', { sessionId })).result as NativeAttention;
        const dialogId = (await read()).dialog!.reply!.id;
        expect(dialogId).toBe(prompt.dialog!.reply!.id);
        const params = { sessionId, dialogId, action: { option: 1 } };
        expect(await resumed.call('native.answer', params)).toMatchObject({ ok: true });
        expect(await resumed.call('native.answer', params)).toMatchObject({
          ok: false,
          error: { code: 'conflict' },
        });
        await eventually(async () => (await read())?.dialog === null);
        expect(await resumed.call('terminal.snapshot', { terminalId: prompt.terminalId })).toMatchObject({
          ok: false,
          error: { code: 'forbidden' },
        });
        await resumed.call('session.close', { sessionId });
      } finally {
        resumed.ws.close();
      }
    } finally {
      vi.unstubAllEnvs();
      desk.ws.close();
      phone.ws.close();
    }
  }, 15000);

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
    const { desk, phone, token, deviceId } = await pairPhone('Self');
    expect(await phone.call('devices.unpairSelf')).toMatchObject({ ok: true });
    expect(d.ctx.auth.devices.has(deviceId)).toBe(false);
    expect(await readFile(path.join(dataDir, 'devices.json'), 'utf8')).not.toContain(deviceId);
    expect((await phone.closed).code).toBe(CLOSE.revoked);
    const again = await connect(d.url, { token }, { headers: { 'x-forwarded-for': '203.0.113.8' } });
    expect((await again.closed).code).toBe(CLOSE.unauthorized);
    desk.ws.close();
  });

  it('denies a late hello verified before another connection finished self-unpair', async () => {
    const { desk, phone, token } = await pairPhone('Second socket');
    const authority = d.ctx.auth.devices;
    const verify = authority.verify.bind(authority);
    let release!: () => void;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    let checked = false;
    const spy = vi.spyOn(authority, 'verify').mockImplementationOnce(async (...args) => {
      const result = await verify(...args);
      checked = !!result;
      await gate;
      return result;
    });
    try {
      const late = await connect(d.url, { token });
      await eventually(() => checked);
      expect(await phone.call('devices.unpairSelf')).toMatchObject({ ok: true });
      const message = vi.fn();
      late.ws.on('message', message);
      release();
      expect((await late.closed).code).toBe(CLOSE.revoked);
      expect(message).not.toHaveBeenCalled();
    } finally {
      release();
      spy.mockRestore();
      desk.ws.close();
      phone.ws.close();
    }
  });

  it('drops a self-unpaired phone immediately and retries a transient registry write failure', async () => {
    const { desk, phone, deviceId } = await pairPhone('Self retry');
    const write = jsonFile.writeJson;
    let failed = false;
    const spy = vi.spyOn(jsonFile, 'writeJson').mockImplementation(async (file, value, ...opts) => {
      if (!failed && file.endsWith('devices.json') && !JSON.stringify(value).includes(deviceId)) {
        failed = true;
        throw new Error('test write failure');
      }
      return write(file, value, ...opts);
    });
    try {
      expect(await phone.call('devices.unpairSelf')).toMatchObject({ ok: true });
      expect((await phone.closed).code).toBe(CLOSE.revoked);
      expect(d.ctx.auth.devices.has(deviceId)).toBe(false);
      await eventually(
        async () => !(await readFile(path.join(dataDir, 'devices.json'), 'utf8')).includes(deviceId),
        { timeoutMs: 1000 },
      );
      expect(failed).toBe(true);
    } finally {
      spy.mockRestore();
      desk.ws.close();
      phone.ws.close();
    }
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

  it('signals when the last question listener leaves a device with another socket open', async () => {
    const { desk, phone, token, deviceId } = await pairPhone('Multiple sockets');
    const background = await connect(d.url, { token });
    await background.next();
    const topics = ['permission.requested', 'native.attention'] as const;
    await phone.call('events.subscribe', { topics });
    const lost = new Set<string>();
    const off = d.ctx.bus.onAny((event) => {
      if (event !== 'devices.changed' || !d.ctx.auth.connectedDeviceIds().has(deviceId)) return;
      for (const topic of topics) {
        if (!d.ctx.auth.connectedDeviceIds(topic).has(deviceId)) lost.add(topic);
      }
    });
    try {
      await phone.call('events.subscribe', { topics: ['native.attention'] });
      await eventually(() => lost.has('permission.requested'));
      expect(lost.has('native.attention')).toBe(false);
      phone.ws.close();
      await eventually(() => lost.has('native.attention'));
      expect(d.ctx.auth.connectedDeviceIds().has(deviceId)).toBe(true);
    } finally {
      off();
      for (const c of [desk, phone, background]) c.ws.close();
    }
  });

  it('native push: registers APNs, the relay capability, encryption key and activity tokens', async () => {
    const { desk, phone, deviceId } = await pairPhone('Native push phone');
    // A one-shot ActivityKit token connection doesn't consume session updates.
    expect(d.ctx.auth.connectedDeviceIds().has(deviceId)).toBe(true);
    expect(d.ctx.auth.connectedDeviceIds('session.updated').has(deviceId)).toBe(false);
    await phone.call('events.subscribe', { topics: ['session.updated'] });
    expect(d.ctx.auth.connectedDeviceIds('session.updated').has(deviceId)).toBe(true);
    const deviceToken = 'a'.repeat(64);
    expect(await desk.call('push.native.registration', { deviceToken })).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    // No relay secret anywhere: the phone proves itself to the relay with App Attest (D120).
    const descriptor = await phone.call('push.native.registration', { deviceToken });
    expect(Object.keys(descriptor.result as object).sort()).toEqual(['publicKey', 'registered', 'relayUrl']);
    expect(descriptor).toMatchObject({
      ok: true,
      result: { relayUrl: DEFAULT_PUSH_RELAY_URL, registered: false },
    });
    const publicKey = (descriptor.result as { publicKey: string }).publicKey;
    expect(Buffer.from(publicKey, 'base64url')).not.toHaveLength(0);
    const signed = (c: string) => c.repeat(64) + '.' + 'A'.repeat(86);
    expect(await phone.call('push.native.activity', { token: 'd'.repeat(64) })).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    const params = {
      deviceToken: 'a'.repeat(64),
      capability: 'a.capability-that-is-long-enough',
      encryptionKey: Buffer.alloc(32, 3).toString('base64url'),
      environment: 'sandbox',
      pushToStartToken: signed('b'),
    };
    expect(await desk.call('push.native.register', params)).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    expect(await phone.call('push.native.register', params)).toMatchObject({ ok: true });
    expect(await phone.call('push.native.registration', { deviceToken })).toMatchObject({
      result: { registered: true },
    });
    expect(await phone.call('push.native.registration', { deviceToken: 'e'.repeat(64) })).toMatchObject({
      result: { registered: false },
    });
    expect(await phone.call('push.native.activity', { key: 'session-1', token: signed('c') })).toMatchObject({
      ok: true,
    });
    expect(await phone.call('push.status')).toMatchObject({ result: { subscribed: true } });
    const devices = d.ctx.auth.devices as unknown as {
      get(id: string): { nativePush?: { activities: Record<string, string>; encryptionKey: string } };
    };
    expect(await phone.call('push.native.activity', { token: signed('d') })).toMatchObject({ ok: true });
    expect(await phone.call('push.native.activity', { key: '__proto__', token: signed('d') })).toMatchObject({
      ok: false,
    });
    expect(devices.get(deviceId).nativePush).toMatchObject({
      pushToStartToken: signed('d'),
      encryptionKey: params.encryptionKey,
      activities: { 'session-1': signed('c') },
    });
    expect(await desk.call('push.native.summary', { enabled: true })).toMatchObject({ ok: false });
    expect(await phone.call('push.native.summary', { enabled: true })).toMatchObject({ ok: true });
    expect(devices.get(deviceId).nativePush?.activities).toEqual({});
    expect(
      await phone.call('push.native.activity', { key: 'cadre-inbox', token: signed('f') }),
    ).toMatchObject({ ok: true });
    expect(await phone.call('push.native.summary', { enabled: true })).toMatchObject({ ok: true });
    expect(devices.get(deviceId).nativePush?.activities).toEqual({ 'cadre-inbox': signed('f') });
    desk.ws.close();
    phone.ws.close();
  });

  it('push: only the desktop allows notifications', async () => {
    const { desk, phone, deviceId } = await pairPhone('Push phone');
    expect((await phone.call('push.status')).result).toMatchObject({ subscribed: false, allowed: false });
    const permission = { deviceId, allowed: true };
    expect((await phone.call('devices.allowNotifications', permission)).ok).toBe(false);
    expect((await desk.call('devices.allowNotifications', permission)).ok).toBe(true);
    expect((await phone.call('push.status')).result).toMatchObject({ allowed: true });
    desk.ws.close();
    phone.ws.close();
  });
});
