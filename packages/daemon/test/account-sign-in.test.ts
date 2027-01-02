import { connect as dial } from 'node:net';
import { networkInterfaces } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listen } from '../src/modules/account/listener.ts';
import { calls, code, otherState, port, state } from './support/accountExamples.ts';
import { accountComputer, bring, callPort, fakeAccounts, portOf } from './support/accountService.ts';
import { gate } from './support/accountVault.ts';
import { eventually } from './support/eventually.ts';

const HOUR = 60 * 60_000;
afterEach(() => void vi.useRealTimers());

/** The examples name a port and a state of their own. */
const at = (real: number, request: (typeof calls)[number]['request'], waiting = state) => ({
  ...request,
  host: request.host.replace(`${port + 1}`, `${real + 1}`).replace(`${port}`, `${real}`),
  body: request.body.replaceAll(state, waiting),
});
const wrong = calls.filter((c) => c.does === 'ignore');

describe('the port that waits for the browser', () => {
  it.each(calls)('AP-3.desktop: $says → $does', async ({ request, does }) => {
    const taken: string[] = [];
    const listener = await listen({ name: 'Cadre', state, take: (c) => taken.push(c) });
    const real = portOf(listener.redirect);
    const answer = await callPort(real, at(real, request));
    expect(answer.status).toBe(does === 'take' ? 200 : 404);
    expect(taken).toEqual(does === 'take' ? [code] : []);
    if (does === 'ignore') {
      expect(answer.text).toBe('');
      expect((await callPort(real, { body: `code=${code}&state=${state}` })).status).toBe(200);
      expect(taken).toEqual([code]);
    }
    listener.close();
  });

  it('AP-1: answers 1,000 wrong calls with 404, and then the real one, once', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    const url = await c.signIn();
    const form = service.login(url);
    const real = portOf(form.redirect);
    for (let i = 0; i < 1000; i += 50) {
      const batch = Array.from({ length: 50 }, (_, n) => wrong[(i + n) % wrong.length]!);
      const answers = await Promise.all(batch.map((w) => callPort(real, at(real, w.request, form.state))));
      expect(answers.map((a) => a.status)).toEqual(batch.map(() => 404));
    }
    expect(await c.status()).toMatchObject({ state: 'waiting', url });
    expect(service.asked('/api/token')).toBe(0);
    const both = await Promise.all([bring(form), bring(form)]);
    expect(both.filter((a) => a.status === 200)).toHaveLength(1);
    expect(await c.until('in')).toMatchObject({ email: 's•••@example.test', way: 'github', stale: false });
    expect(service.asked('/api/token')).toBe(1);
    expect((await bring(form)).status).toBe(0);
  });

  it('AP-1: listens on 127.0.0.1 alone, before the link exists', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    const { redirect } = service.login(await c.signIn());
    const reach = (host: string) =>
      new Promise<boolean>((resolve) => {
        const socket = dial(portOf(redirect), host);
        const done = (open: boolean) => {
          socket.destroy();
          resolve(open);
        };
        socket.once('connect', () => done(true)).once('error', () => done(false));
        socket.setTimeout(1000, () => done(false));
      });
    expect(await reach('127.0.0.1')).toBe(true);
    const others = Object.values(networkInterfaces()).flatMap((all) => all ?? []);
    for (const { address } of others.filter(
      (a) => a.address !== '127.0.0.1' && !a.address.startsWith('fe80'),
    ))
      expect(await reach(address), address).toBe(false);
  });

  it('AP-1: refuses two Host headers and none', async () => {
    const taken: string[] = [];
    const listener = await listen({ name: 'Cadre', state, take: (c) => taken.push(c) });
    const real = portOf(listener.redirect);
    const body = `code=${code}&state=${state}`;
    for (const hosts of [[`127.0.0.1:${real}`, `127.0.0.1:${real}`], []]) {
      const answer = await new Promise<string>((resolve) => {
        const socket = dial(real, '127.0.0.1');
        let text = '';
        socket.on('data', (part) => {
          text += part;
        });
        socket.on('close', () => resolve(text));
        socket.write(
          `POST /signed-in HTTP/1.1\r\n${hosts.map((h) => `Host: ${h}\r\n`).join('')}Content-Type: application/x-www-form-urlencoded\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
        );
      });
      expect(answer.split('\r\n')[0]).toContain('404');
    }
    expect(taken).toEqual([]);
    listener.close();
  });

  it('AP-1: refuses the right fields in another method or type, and in a long body', async () => {
    const taken: string[] = [];
    const listener = await listen({ name: 'Cadre', state, take: (c) => taken.push(c) });
    const real = portOf(listener.redirect);
    const body = `code=${code}&state=${state}`;
    for (const other of [
      { method: 'PUT' },
      { type: 'text/plain' },
      { type: '' },
      { body: body + '&'.repeat(4096) },
    ])
      expect((await callPort(real, { body, ...other })).status).toBe(404);
    expect(taken).toEqual([]);
    listener.close();
  });

  it('AP-1: takes one of two right answers that arrive in the same moment', async () => {
    const taken: string[] = [];
    const listener = await listen({ name: 'Cadre', state, take: (c) => taken.push(c) });
    const real = portOf(listener.redirect);
    const body = `code=${code}&state=${state}`;
    const head = `POST /signed-in HTTP/1.1\r\nHost: 127.0.0.1:${real}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: ${body.length}\r\n\r\n`;
    // Several on each connection, in one piece, so the next is already there while the first is answered.
    const sockets = [0, 1, 2].map(() => dial(real, '127.0.0.1').on('error', () => {}));
    const closed = sockets.map((socket) => new Promise((resolve) => socket.once('close', resolve)));
    for (const socket of sockets) socket.resume().end((head + body).repeat(3));
    await Promise.all(closed);
    expect(taken).toEqual([code]);
  });

  it('AP-1: shows one fixed page that keeps and tells nothing', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service, { version: '1.2.3-beta.4' });
    const form = service.login(await c.signIn());
    const answer = await bring(form);
    expect(answer.headers).toMatchObject({
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      connection: 'close',
    });
    expect(answer.headers['content-security-policy']).toMatch(/^default-src 'none'; style-src 'sha256-/);
    expect(answer.text).toContain('Go back to Cadre Beta');
    expect(answer.text).not.toContain(form.code);
    expect(answer.text).not.toContain(form.state);
    expect(answer.text).not.toMatch(/<script|<a |<form|https?:/);
  });

  it('AP-1: stops after an hour, whatever the clock of the computer says', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const service = await fakeAccounts();
    let now = 1_000 * 24 * HOUR;
    const c = await accountComputer(service, { now: () => now });
    const form = service.login(await c.signIn());
    now += 400 * 24 * HOUR;
    vi.advanceTimersByTime(HOUR - 1);
    now -= 800 * 24 * HOUR;
    expect((await callPort(portOf(form.redirect), { path: '/' })).status).toBe(404);
    expect(await c.status()).toMatchObject({ state: 'waiting' });
    await c.told();
    vi.advanceTimersByTime(1);
    expect(await c.told()).toEqual([{ state: 'out', why: 'unfinished', available: true }]);
    expect((await bring(form)).status).toBe(0);
    expect(service.asked('/api/token')).toBe(0);
  });
});

describe('the end of the hour when the timer is late', () => {
  it.each(['the form', 'the window'])('AP-1: %s comes first and finds nobody waiting', async (first) => {
    const service = await fakeAccounts();
    let elapsed = 5_000;
    const c = await accountComputer(service, { elapsed: () => elapsed });
    const form = service.login(await c.signIn());
    elapsed += HOUR - 1;
    expect(await c.status()).toMatchObject({ state: 'waiting' });
    elapsed += 1;
    await c.told();
    const out = { state: 'out', why: 'unfinished', available: true };
    if (first === 'the form') {
      const late = await bring(form);
      expect(late.status).toBe(404);
      expect(late.text).toBe('');
    } else expect(await c.status()).toEqual(out);
    // Nobody has asked for the status after the form.
    expect(await c.told()).toEqual([out]);
    expect((await bring(form)).status).toBe(0);
    expect(await c.status()).toEqual(out);
    expect(await c.told()).toEqual([]);
    expect(service.asked('/api/token')).toBe(0);
  });

  it('AP-1: an answer in the last moment is taken, however long the rest lasts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const service = await fakeAccounts();
    let elapsed = 5_000;
    const c = await accountComputer(service, { elapsed: () => elapsed });
    const asking = gate();
    service.state.reply = async (at) => {
      if (at === '/api/token') await asking.pass();
      return undefined;
    };
    const form = service.login(await c.signIn());
    elapsed += HOUR - 1;
    expect((await bring(form)).status).toBe(200);
    await asking.reached;
    elapsed += HOUR;
    vi.advanceTimersByTime(HOUR);
    vi.useRealTimers();
    expect(await c.status()).toMatchObject({ state: 'finishing' });
    asking.go();
    await c.until('in');
  });
});

describe('the right answer when nobody waits for it', () => {
  it('AP-3.desktop: taken already, cancelled, stopped and started anew, never asked', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    const first = service.login(await c.signIn());
    expect(await c.ok('account.cancel')).toEqual({ state: 'out', available: true });
    expect((await bring(first)).status).toBe(0);

    const second = service.login(await c.signIn());
    await c.stop();
    expect((await bring(second)).status).toBe(0);
    const anew = await accountComputer(service, { dataDir: c.dataDir });
    expect(await anew.status()).toEqual({ state: 'out', available: true });
    const third = service.login(await anew.signIn());
    for (const late of [first, second])
      expect((await bring({ ...late, redirect: third.redirect })).status).toBe(404);
    expect((await bring({ ...third, state: otherState })).status).toBe(404);
    expect(await anew.status()).toMatchObject({ state: 'waiting' });
    expect(service.asked('/api/token')).toBe(0);

    await bring(third);
    await anew.until('in');
    expect((await bring(third)).status).toBe(0);
    expect(service.asked('/api/token')).toBe(1);
  });

  it('AP-3.desktop: a new press of Sign in ends the one before', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    const old = service.login(await c.signIn());
    const url = await c.signIn();
    expect(service.login(url).state).not.toBe(old.state);
    expect((await bring(old)).status).toBe(0);
    expect(await c.status()).toMatchObject({ state: 'waiting', url });
    // Two at the same moment: one link works, and the other call says so.
    const both = await Promise.all([c.call('account.signIn'), c.call('account.signIn')]);
    expect(both.map((r) => r.ok)).toEqual([false, true]);
    await bring(service.login((both[1] as { result: { url: string } }).result.url));
    await c.until('in');
  });
});

describe('who the answer is for', () => {
  it('AP-2: Cadre and Cadre Beta wait at once and ignore each other’s answers', async () => {
    const service = await fakeAccounts();
    const official = await accountComputer(service, { version: '1.2.3' });
    const beta = await accountComputer(service, { version: '1.2.4-beta.1' });
    const one = service.login(await official.signIn());
    const two = service.login(await beta.signIn());
    expect((await bring({ ...one, redirect: two.redirect })).status).toBe(404);
    expect((await bring({ ...two, redirect: one.redirect })).status).toBe(404);
    expect(await official.status()).toMatchObject({ state: 'waiting' });
    expect(await beta.status()).toMatchObject({ state: 'waiting' });
    await Promise.all([bring(one), bring(two)]);
    await Promise.all([official.until('in'), beta.until('in')]);
    const clients = service.requests.filter((r) => r.path === '/api/token').map((r) => r.body.client);
    expect(clients.sort()).toEqual(['cadre-desktop', 'cadre-desktop-beta']);
  });

  it('AP-2: one never gets a session with the other’s code', async () => {
    const service = await fakeAccounts();
    const official = await accountComputer(service, { version: '1.2.3' });
    const beta = await accountComputer(service, { version: '1.2.4-beta.1' });
    const one = service.login(await official.signIn());
    const two = service.login(await beta.signIn());
    await bring({ ...two, code: one.code });
    expect(await beta.until('out')).toMatchObject({ why: 'unfinished' });
    expect(service.sessions.size).toBe(0);
    await bring(one);
    await official.until('in');
  });

  it('AP-4: a program that calls itself Cadre gets nothing from a sign-in that Cadre started', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    const got: string[] = [];
    const program = await listen({ name: 'Cadre', state, take: (found) => got.push(found) });
    const form = service.login(await c.signIn());
    // The page brings the code to the port that Cadre holds, and the program can't take that port.
    expect(form.redirect).not.toBe(program.redirect);
    const taken = await new Promise((resolve) => {
      import('node:net').then(({ createServer }) => {
        const thief = createServer().once('error', () => resolve(false));
        thief.listen(portOf(form.redirect), '127.0.0.1', () => thief.close(() => resolve(true)));
      });
    });
    expect(taken).toBe(false);
    await bring(form);
    await c.until('in');
    expect(got).toEqual([]);
    program.close();
  });

  it('AP-5.desktop: a code that was caught on its way is worth nothing without the verifier', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    const url = await c.signIn();
    const form = service.login(url);
    const challenge = new URL(url).searchParams.get('challenge')!;
    const use = async (client: string, verifier: string) => {
      const body = JSON.stringify({ client, redirect: form.redirect, code: form.code, verifier });
      const headers = { 'Content-Type': 'application/json' };
      return (await fetch(`${service.origin}/api/token`, { method: 'POST', headers, body })).status;
    };
    // Everything that leaves the daemon before the exchange: the link. What is in it opens nothing.
    for (const client of ['cadre-desktop', 'cadre-desktop-beta'])
      for (const verifier of [challenge, form.state, 'v'.repeat(43)])
        expect(await use(client, verifier)).toBe(409);
    expect(service.sessions.size).toBe(0);
    await bring(form);
    await c.until('in');
    const { verifier, client } = service.requests.findLast((r) => r.path === '/api/token')!.body;
    expect(verifier).toMatch(/^[\w-]{43}$/);
    expect(url).not.toContain(verifier);
    // Used once, it is over for everybody.
    expect(await use(client!, verifier!)).toBe(409);
  });

  it('AP-5.desktop: every sign-in has its own state and verifier', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    for (let i = 0; i < 3; i++) {
      await bring(service.login(await c.signIn()));
      await c.until('in');
      await c.ok('account.signOut');
    }
    const verifiers = service.requests.flatMap((r) => r.body.verifier ?? []);
    expect(new Set(verifiers).size).toBe(3);
    await eventually(() => service.sessions.size === 0);
  });
});
