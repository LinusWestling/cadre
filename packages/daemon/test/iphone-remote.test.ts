import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { get, type IncomingHttpHeaders } from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RunningDaemon, startDaemon } from '../src/daemon.ts';
import { TEST_TOKEN as TOKEN, testConfig } from './support/context.ts';
import { tempDir } from './support/tmp.ts';
import { connect } from './support/ws.ts';

/** What the daemon offers to the native iPhone app, which reaches it under the remote provider's host. */
const HOST = 'studio-mac.tail1234.ts.net';
/** A phone paired by a build that still had the web app, with its web push subscription. */
const OLD_TOKEN = 'token-of-an-old-web-phone';

describe('a remote host, as the iPhone app uses it', () => {
  let d: RunningDaemon;
  let dataDir: string;

  beforeAll(async () => {
    dataDir = await tempDir();
    const uiDir = path.join(dataDir, 'ui');
    await mkdir(path.join(uiDir, 'assets'), { recursive: true });
    await writeFile(path.join(uiDir, 'index.html'), '<!doctype html><title>Desktop shell</title>');
    await writeFile(path.join(uiDir, 'assets', 'index.js'), 'export {};');
    await writeFile(path.join(dataDir, 'vapid.json'), '{"publicKey":"old","privateKey":"old"}');
    await writeFile(
      path.join(dataDir, 'devices.json'),
      JSON.stringify({
        version: 1,
        devices: [
          {
            id: 'old-phone',
            name: 'Old web phone',
            kind: 'installed-app',
            tokenHash: createHash('sha256').update(OLD_TOKEN).digest('hex'),
            createdAt: '2026-12-10T10:00:00.000Z',
            notificationsAllowed: true,
            push: {
              endpoint: 'https://web.push.apple.com/abc',
              keys: { p256dh: 'p256dh', auth: 'auth' },
              createdAt: '2026-12-10T10:00:00.000Z',
            },
          },
        ],
      }),
    );
    d = await startDaemon({ ...testConfig(dataDir), uiDir });
    d.ctx.auth.policy.allowOrigin(`https://${HOST}`);
  });
  afterAll(async () => {
    await d.stop();
    await rm(dataDir, { recursive: true, force: true });
  });

  const fetchAs = (host: string, pathname: string) =>
    new Promise<{ status?: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
      get(`${d.url}${pathname}`, { headers: { host } }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      }).on('error', reject);
    });

  it('serves no UI to a remote host, and the whole UI on loopback', async () => {
    for (const pathname of ['/', '/index.html', '/assets/index.js', '/api/chat-html-frame', '/sw.js']) {
      const remote = await fetchAs(HOST, pathname);
      expect({ pathname, status: remote.status }).toEqual({ pathname, status: 404 });
      expect(remote.body).not.toContain('Desktop shell');
    }
    const local = new URL(d.url).host;
    expect((await fetchAs(local, '/')).body).toContain('Desktop shell');
    expect((await fetchAs(local, '/assets/index.js')).status).toBe(200);
    expect((await fetchAs(HOST, '/api/health')).status).toBe(200);
  });

  it('answers the address in the pairing QR with plain text naming the iPhone app', async () => {
    const res = await fetchAs(HOST, '/install');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.body).toContain('Cadre iPhone app');
  });

  it('pairs a native app, which sends no Origin, over the remote host', async () => {
    const desk = await connect(d.url, { token: TOKEN });
    await desk.next();
    await desk.call('events.subscribe', { topics: ['pairing.pending'] });
    const code = (await desk.call('pairing.start')).result as { code: string; installUrl: string };
    expect(new URL(code.installUrl).pathname).toBe('/install');

    const headers = { host: HOST, 'x-forwarded-for': '100.64.0.9' };
    const phone = await connect(
      d.url,
      { pairing: { code: code.code, deviceName: 'iPhone', kind: 'installed-app' } },
      { headers },
    );
    expect(await phone.next()).toMatchObject({ type: 'pairing' });
    const pending = (await desk.event('pairing.pending')).data as { pairingId: string };
    await desk.call('pairing.confirm', { pairingId: pending.pairingId, accept: true });
    const welcome = await phone.next();
    expect(welcome).toMatchObject({ type: 'welcome', role: 'device' });

    const again = await connect(d.url, { token: welcome.deviceToken as string }, { headers });
    expect(await again.next()).toMatchObject({ type: 'welcome', role: 'device' });
    for (const c of [desk, phone, again]) c.close();
  });

  it('keeps a phone with a web push subscription listed, connectable and revocable', async () => {
    const desk = await connect(d.url, { token: TOKEN });
    await desk.next();
    const listed = async () => (await desk.call('devices.list')).result as { id: string; push: boolean }[];
    expect(await listed()).toContainEqual(expect.objectContaining({ id: 'old-phone', push: false }));

    const phone = await connect(d.url, { token: OLD_TOKEN }, { headers: { host: HOST } });
    expect(await phone.next()).toMatchObject({ type: 'welcome', deviceId: 'old-phone' });
    expect(await phone.call('push.status')).toMatchObject({ result: { subscribed: false, allowed: true } });
    // A method an older build may still call is simply unknown.
    for (const method of ['push.vapidKey', 'push.subscribe', 'push.unsubscribe'])
      expect(await phone.call(method)).toMatchObject({ ok: false, error: { code: 'not_found' } });

    expect(await desk.call('devices.revoke', { deviceId: 'old-phone' })).toMatchObject({ ok: true });
    expect((await phone.closed).code).toBe(4410);
    expect((await listed()).map((x) => x.id)).not.toContain('old-phone');
    desk.close();
  });
});
