import { readdirSync, readFileSync } from 'node:fs';
import { Server } from 'node:net';
import path from 'node:path';
import type { AccountStatus } from '@aieditor/shared';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { startDaemon } from '../src/daemon.ts';
import { accountDisk } from './support/accountDisk.ts';
import { accountComputer, bring, DAY, fakeAccounts, person, type Reply } from './support/accountService.ts';
import { fakeVault, type Gate, gate } from './support/accountVault.ts';
import { TEST_TOKEN, testConfig } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';
import { connect } from './support/ws.ts';

const saved = (c: { dataDir: string }) =>
  JSON.parse(readFileSync(path.join(c.dataDir, 'account.json'), 'utf8')).sealed as string | null;
const brokenDisk = () => {
  const disk = accountDisk();
  onTestFinished(disk.restore);
  return disk;
};
const other = 'n•••@example.test';
const HOUR = 60 * 60_000;

/** A computer whose saved account does not open, because the system's storage is locked. */
async function locked(service: Awaited<ReturnType<typeof fakeAccounts>>) {
  const vault = fakeVault();
  const old = await accountComputer(service, { vault });
  await old.signedIn();
  await old.stop();
  vault.locked = true;
  const c = await accountComputer(service, { vault, dataDir: old.dataDir });
  expect(await c.status()).toMatchObject({ state: 'out', why: 'locked' });
  return { vault, c, sealed: saved(c)! };
}
/** The system refuses to open what is saved, and seals new things. */
const onlySeals = (vault: ReturnType<typeof fakeVault>) => {
  const { open } = vault;
  vault.locked = false;
  const refuse = async (): Promise<string> => {
    vault.opened++;
    throw new Error('not yet');
  };
  vault.open = refuse;
  return () => {
    vault.open = open;
  };
};
/** Holds the service's answers to one path. */
const holdReply = (service: Awaited<ReturnType<typeof fakeAccounts>>, at: string) => {
  const held = gate();
  service.state.reply = async (asked, real) => {
    if (asked === at) await held.pass();
    return real;
  };
  return held;
};

describe('a sign-in, step by step', () => {
  it('AP-8.desktop: tells the window at each step, and says signed in only when the session is saved', async () => {
    const service = await fakeAccounts();
    const disk = brokenDisk();
    const vault = fakeVault();
    const c = await accountComputer(service, { vault });
    await c.ok('account.refresh');
    expect(await c.told()).toEqual([{ state: 'out', available: true }]);

    vault.checking = gate();
    const link = c.ok<{ url: string; number: number }>('account.signIn');
    await vault.checking.reached;
    expect(await c.told()).toEqual([{ state: 'out', available: true }]);
    vault.checking.go();
    const { url, number } = await link;
    expect(await c.told()).toEqual([{ state: 'waiting', number, url, available: true }]);

    const answer = holdReply(service, '/api/token');
    await bring(service.login(url));
    await answer.reached;
    expect(await c.told()).toEqual([{ state: 'finishing', number, available: true }]);

    vault.sealing = gate();
    answer.go();
    await vault.sealing.reached;
    disk.written = gate();
    disk.renamed = gate();
    vault.sealing.go();
    await disk.written.reached;
    expect(await c.status()).toEqual({ state: 'finishing', number, available: true });
    expect(saved(c)).toBeNull();
    disk.written.go();
    await disk.renamed.reached;
    expect(await c.status()).toEqual({ state: 'finishing', number, available: true });
    expect(saved(c)).not.toBeNull();
    expect(await c.told()).toEqual([]);
    disk.renamed.go();
    await c.news();
    const now = await c.status();
    expect(now).toMatchObject({ state: 'in', number, email: person.email });
    expect(await c.told()).toEqual([now]);
    expect(service.asked('/api/account')).toBe(0);

    await c.leave();
    expect(await c.told()).toEqual([
      { state: 'leaving', number, stuck: false, available: true },
      { state: 'out', available: true },
    ]);
  });

  it('AP-8.desktop: a lost or unusable answer leaves nobody signed in, and a new sign-in works', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    const replies: Reply[] = [
      'lost',
      { status: 503, body: { error: 'unavailable' } },
      { status: 409, body: { error: 'closed' } },
      { status: 200, type: 'text/html', body: '<p>Welcome to the hotel</p>' },
      { status: 200, body: { ...person } },
      { status: 200, body: { ...person, session: 'A'.repeat(80), more: 'x'.repeat(20_000) } },
    ];
    for (const reply of replies) {
      const answer = gate();
      service.state.reply = async (at) => {
        if (at !== '/api/token') return undefined;
        await answer.pass();
        return reply;
      };
      const before = service.asked('/api/token');
      await bring(service.login(await c.signIn()));
      await answer.reached;
      expect(await c.status()).toMatchObject({ state: 'finishing' });
      await c.told();
      answer.go();
      await c.news();
      expect(await c.told()).toEqual([{ state: 'out', why: 'unfinished', available: true }]);
      expect(service.asked('/api/token')).toBe(before + 1);
      expect(saved(c)).toBeNull();
    }
    service.state.reply = undefined;
    await c.signedIn();
  });

  it.each(['sealed', 'written'])(
    'AP-8.desktop: a session that can’t be %s is ended, once, and the window hears it',
    async (what) => {
      const service = await fakeAccounts();
      const disk = brokenDisk();
      const vault = fakeVault();
      const c = await accountComputer(service, { vault });
      vault.sealing = gate();
      await bring(service.login(await c.signIn()));
      await vault.sealing.reached;
      await c.told();
      if (what === 'sealed') vault.locked = true;
      else disk.noWrites = 'ENOSPC';
      vault.sealing.go();
      await c.news();
      expect(await c.told()).toEqual([{ state: 'out', why: 'unfinished', available: true }]);
      await eventually(() => service.sessions.size === 0);
      await c.stop();
      expect(service.asked('/api/session/end')).toBe(1);
      expect(saved(c)).toBeNull();
      expect(readdirSync(c.dataDir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    },
  );

  it('AP-8.desktop: a session in an answer that is otherwise unusable is ended too', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    service.state.person.way = 'a-new-way';
    await bring(service.login(await c.signIn()));
    expect(await c.until('out')).toMatchObject({ why: 'unfinished' });
    await c.stop();
    expect(service.asked('/api/session/end')).toBe(1);
    expect(service.sessions.size).toBe(0);
  });

  it('AP-8.desktop: a late answer of an older sign-in does not disturb the newer one', async () => {
    const service = await fakeAccounts();
    const late = holdReply(service, '/api/token');
    const c = await accountComputer(service);
    await bring(service.login(await c.signIn()));
    await late.reached;
    const url = await c.signIn();
    service.state.reply = undefined;
    service.state.person.email = other;
    await bring(service.login(url));
    await c.until('in');
    late.go();
    await eventually(() => service.sessions.size === 1);
    expect(await c.status()).toMatchObject({ state: 'in', email: other });
  });

  /** Where a sign-in can be when something else ends it. From `written` on, closing the app saves it first. */
  const moments = ['asking', 'sealing', 'written', 'renamed'] as const;
  const ends = ['a press', 'stop'] as const;
  it.each(moments.flatMap((moment) => ends.map((end) => [end, moment] as const)))(
    'AP-8.desktop: %s while it is %s: disk, service and window agree',
    async (end, moment) => {
      const service = await fakeAccounts();
      const disk = brokenDisk();
      const vault = fakeVault();
      const c = await accountComputer(service, { vault });
      const form = service.login(await c.signIn());
      let here: Gate = gate();
      if (moment === 'asking') here = holdReply(service, '/api/token');
      else if (moment === 'sealing') vault.sealing = here;
      else disk[moment] = here;
      await bring(form);
      await here.reached;
      expect(service.sessions.size).toBe(1);

      await c.told();
      const ending = end === 'stop' ? c.stop() : c.leave();
      const saving = moment === 'written' || moment === 'renamed';
      // Before the save it ends at once. Afterwards it is taken back, and only the disk has to be waited for.
      if (!saving) await ending;
      else if (end !== 'stop') await eventually(() => service.sessions.size === 0);
      here.go();
      const now = await ending;
      const state = saving && end === 'stop' ? 'in' : 'out';
      if (now) expect(now).toEqual({ state: 'out', available: true });
      // Nobody was shown as signed in meanwhile, by any of the news.
      if (now) expect((await c.told()).map((t) => t.state)).not.toContain('in');
      // What arrives late is given back. A request that the app gave up can have reached the service before.
      const gaveUp = moment === 'asking' && end === 'stop';
      if (moment === 'asking' && !gaveUp) await eventually(() => service.sessions.size === 0);
      await c.stop();
      if (!gaveUp) expect(service.sessions.size).toBe(state === 'in' ? 1 : 0);
      expect(saved(c) === null).toBe(state === 'out');
      const anew = await accountComputer(service, { vault, dataDir: c.dataDir });
      expect(await anew.status()).toMatchObject({ state });
    },
  );

  it('AP-8.desktop: the rest of the app does not notice a service that hangs', async () => {
    const service = await fakeAccounts();
    service.state.reply = () => new Promise<Reply>(() => {});
    const d = await startDaemon(testConfig(await tempDir()), {
      keepAwake: () => {},
      account: { vault: fakeVault(), origin: service.origin },
    });
    const window = await connect(d.url, { token: TEST_TOKEN });
    await window.next();
    const asking = window.call('account.refresh', {}, 100).catch(() => {});
    await eventually(() => service.requests.length > 0);
    for (const m of ['app.info', 'repo.recent', 'session.list', 'settings.get', 'account.status'])
      expect(await window.call(m, {}, 1000), m).toMatchObject({ ok: true });
    const before = Date.now();
    await d.stop();
    expect(Date.now() - before).toBeLessThan(3000);
    await asking;
  });

  it('AP-8.desktop: signed in, it stays so through restarts without a request', async () => {
    const service = await fakeAccounts();
    const vault = fakeVault();
    const c = await accountComputer(service, { vault });
    await c.signedIn();
    await c.stop();
    const requests = service.requests.length;
    for (let i = 0; i < 3; i++) {
      const anew = await accountComputer(service, { vault, dataDir: c.dataDir });
      expect(await anew.status()).toMatchObject({ state: 'in', email: person.email, way: 'github' });
      await anew.stop();
    }
    expect(service.requests.length).toBe(requests);
  });

  it('AP-8.desktop: refuses to sign in over somebody, and while the service lists no such app', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    await c.signedIn();
    expect(await c.call('account.signIn')).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await c.status()).toMatchObject({ state: 'in' });

    service.state.open = { web: ['github'], 'cadre-desktop': [] };
    const unlisted = await accountComputer(service);
    // Not `unsupported`: that one says that this computer can't keep a session.
    const refused = { ok: false, error: { code: 'conflict' } };
    expect(await unlisted.call('account.signIn')).toMatchObject(refused);
    expect(await unlisted.ok('account.refresh')).toEqual({ state: 'out', available: false });
    expect(await unlisted.call('account.signIn')).toMatchObject(refused);
  });
});

describe('which action counts', () => {
  it('AP-8.desktop: a press right after the link wins, through the daemon’s real server', async () => {
    const service = await fakeAccounts();
    const d = await startDaemon(testConfig(await tempDir()), {
      keepAwake: () => {},
      account: { vault: fakeVault(), origin: service.origin },
    });
    onTestFinished(() => d.stop());
    const window = await connect(d.url, { token: TEST_TOKEN });
    await window.next();
    await window.call('account.refresh');
    const out = { state: 'out', available: true };
    for (let i = 0; i < 20; i++) {
      const { result } = (await window.call('account.signIn')) as { result: { number: number } };
      const { number } = result;
      const pressed = [window.call('account.signOut', { number }), window.call('account.status')];
      expect(await Promise.all(pressed)).toMatchObject([{ ok: true, result: out }, { result: out }]);
    }
  });

  it('AP-8.desktop: a second press of Sign in ends one that has only begun', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    await c.ok('account.refresh');
    const [first, second] = await Promise.all([c.call('account.signIn'), c.call('account.signIn')]);
    expect(first).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(second.ok).toBe(true);
    expect(await c.status()).toMatchObject({ state: 'waiting' });
  });

  it.each(['checks the storage', 'opens the port'])(
    'AP-8.desktop: ended while it %s, a sign-in gives no link and nothing listens',
    async (step) => {
      const service = await fakeAccounts();
      const vault = fakeVault();
      const c = await accountComputer(service, { vault });
      // One that failed before. The next one says nothing about it.
      service.state.reply = (at) => (at === '/api/token' ? 'lost' : undefined);
      await bring(service.login(await c.signIn()));
      expect(await c.until('out')).toMatchObject({ why: 'unfinished' });
      const here = gate();
      const servers: Server[] = [];
      const { listen } = Server.prototype;
      const spy = vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server, ...args) {
        servers.push(this);
        void here.pass().then(() => Reflect.apply(listen, this, args));
        return this;
      } as typeof listen);
      onTestFinished(() => spy.mockRestore());
      if (step === 'checks the storage') vault.checking = here;
      const link = c.call('account.signIn');
      await here.reached;
      expect(await c.status()).toEqual({ state: 'out', available: true });
      await c.stop();
      here.go();
      expect(await link).toMatchObject({ ok: false, error: { code: 'conflict' } });
      expect(servers).toHaveLength(step === 'opens the port' ? 1 : 0);
      for (const server of servers) expect(server.listening).toBe(false);
      expect(await c.status()).toEqual({ state: 'out', available: true });
    },
  );

  it('AP-8.desktop: signing out and in again at once leaves the new sign-in waiting', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    await c.signedIn();
    const number = await c.number();
    const [, link] = await Promise.all([
      c.ok('account.signOut', { number }),
      c.ok<{ url: string; number: number }>('account.signIn'),
    ]);
    expect(await c.status()).toEqual({ state: 'waiting', ...link, available: true });
    await eventually(() => service.sessions.size === 0);
    await bring(service.login(link.url));
    await c.until('in');
  });

  it('AP-8.desktop: of two sign-ins that wait for the system together, the newer one counts', async () => {
    const service = await fakeAccounts();
    const { vault, c } = await locked(service);
    const asking = gate();
    const before = vault.opened;
    onlySeals(vault);
    const refuse = vault.open as () => Promise<string>;
    vault.open = async () => {
      await asking.pass();
      return refuse();
    };
    const both = [c.call('account.signIn'), c.call('account.signIn')];
    await asking.reached;
    asking.go();
    const [older, newer] = await Promise.all(both);
    expect(older).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(newer).toMatchObject({ ok: true });
    expect(vault.opened).toBe(before + 1);
    const { url } = (newer as { result: { url: string } }).result;
    expect(await c.status()).toMatchObject({ state: 'waiting', url });
  });

  it('AP-11.desktop: an old record that could open again does not come back during a new sign-in', async () => {
    const service = await fakeAccounts();
    const disk = brokenDisk();
    const { vault, c, sealed } = await locked(service);
    const opensAgain = onlySeals(vault);
    const { url } = await c.ok<{ url: string }>('account.signIn');
    opensAgain();
    const asked = vault.opened;
    expect(await c.ok('account.refresh')).toMatchObject({ state: 'waiting', url });
    service.state.person.email = other;
    disk.written = gate();
    await bring(service.login(url));
    await disk.written.reached;
    expect(saved(c)).toBe(sealed);
    const looking = c.ok('account.refresh');
    disk.written.go();
    expect(await looking).toMatchObject({ state: 'in', email: other });
    expect(vault.opened).toBe(asked);
    await c.stop();
    const anew = await accountComputer(service, { vault, dataDir: c.dataDir });
    expect(await anew.status()).toMatchObject({ state: 'in', email: other });
  });

  it.each(['cancelled', 'not saved'])(
    'AP-11.desktop: a locked record is still there after a new sign-in that was %s',
    async (how) => {
      const service = await fakeAccounts();
      const disk = brokenDisk();
      const { vault, c, sealed } = await locked(service);
      const number = await c.number();
      const opensAgain = onlySeals(vault);
      const { url } = await c.ok<{ url: string }>('account.signIn');
      if (how === 'cancelled') {
        expect(await c.leave()).toMatchObject({ state: 'out', why: 'locked', number });
      } else {
        service.state.person.email = other;
        disk.noWrites = 'EIO';
        await bring(service.login(url));
        expect(await c.until('out')).toMatchObject({ why: 'locked', number });
        disk.noWrites = undefined;
      }
      expect(saved(c)).toBe(sealed);
      opensAgain();
      expect(await c.ok('account.refresh')).toMatchObject({ state: 'in', email: person.email });
    },
  );

  it('AP-11.desktop: a record that could open again does not undo a sign-out that is being saved', async () => {
    const service = await fakeAccounts();
    const disk = brokenDisk();
    const { vault, c } = await locked(service);
    disk.written = gate();
    const leaving = c.leave();
    await disk.written.reached;
    vault.locked = false;
    const looking = c.ok('account.refresh');
    disk.written.go();
    const out = { state: 'out', available: true };
    expect(await leaving).toEqual(out);
    expect(await looking).toEqual(out);
    expect(await c.status()).toEqual(out);
    expect(saved(c)).toBeNull();
  });
});

describe('closing the app', () => {
  it('AP-8.desktop: a sign-out during the save is finished, here and at the service', async () => {
    const service = await fakeAccounts();
    const disk = brokenDisk();
    const vault = fakeVault();
    const c = await accountComputer(service, { vault });
    const form = service.login(await c.signIn());
    disk.written = gate();
    await bring(form);
    await disk.written.reached;
    const number = await c.number();
    const leaving = c.leave(number);
    const stopping = c.stop();
    disk.written.go();
    await stopping;
    // All of it is done by now, because the process ends here.
    expect(saved(c)).toBeNull();
    expect(service.sessions.size).toBe(0);
    expect(await leaving).toMatchObject({ state: 'out' });
  });

  it('AP-8.desktop: does not wait for the system’s password question, but for the sign-out behind it', async () => {
    const service = await fakeAccounts();
    const { vault, c } = await locked(service);
    vault.opening = gate();
    const leaving = c.leave();
    await vault.opening.reached;
    await c.stop();
    expect(saved(c)).toBeNull();
    expect(await leaving).toMatchObject({ state: 'out' });
  });

  it('AP-8.desktop: a slow disk that answers after it does not make the system ask for a password', async () => {
    const service = await fakeAccounts();
    const disk = brokenDisk();
    const vault = fakeVault();
    const old = await accountComputer(service, { vault });
    await old.signedIn();
    await old.stop();
    const c = await accountComputer(service, { vault, dataDir: old.dataDir });
    disk.reading = gate();
    const looking = c.status();
    await disk.reading.reached;
    await c.stop();
    expect(await looking).toMatchObject({ state: 'out' });
    disk.reading.go();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(vault.opened).toBe(0);
  });

  it('AP-8.desktop: waits three seconds for a disk that hangs, for all of it together', async () => {
    const service = await fakeAccounts();
    const disk = brokenDisk();
    const clock = { now: 20_000 * DAY };
    const c = await accountComputer(service, { now: () => clock.now });
    await c.signedIn();
    clock.now += HOUR;
    disk.written = gate();
    // One write hangs, and behind it the sign-out with its own.
    const looking = c.ok('account.refresh');
    await disk.written.reached;
    const leaving = c.leave();
    await eventually(() => service.sessions.size === 0);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());
    const soon = () => new Promise((resolve) => setImmediate(resolve));
    let stopped = false;
    const stopping = c.stop().then(() => {
      stopped = true;
    });
    for (let i = 0; i < 20; i++) await soon();
    vi.advanceTimersByTime(2999);
    for (let i = 0; i < 20; i++) await soon();
    expect(stopped).toBe(false);
    vi.advanceTimersByTime(1);
    await stopping;
    vi.useRealTimers();
    expect(saved(c)).not.toBeNull();
    disk.written.go();
    await Promise.all([looking, leaving]);
    expect(saved(c)).toBeNull();
    expect(service.asked('/api/session/end')).toBe(1);
  });

  it('AP-8.desktop: nothing is written or sent after it, and nothing new begins', async () => {
    const service = await fakeAccounts();
    const vault = fakeVault();
    const clock = { now: 20_000 * DAY };
    const c = await accountComputer(service, { vault, now: () => clock.now });
    await c.signedIn();
    const number = await c.number();
    clock.now += DAY;
    service.state.person.email = other;
    vault.sealing = gate();
    const list = holdReply(service, '/accounts.json');
    const looking = c.ok('account.refresh');
    await Promise.all([vault.sealing.reached, list.reached]);
    const before = readFileSync(path.join(c.dataDir, 'account.json'), 'utf8');
    const requests = service.requests.length;
    clock.now += 5000;
    await c.stop();
    for (const [m, params] of [['signIn'], ['signOut', { number }]] as const)
      expect(await c.call(`account.${m}`, params)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    vault.sealing.go();
    await looking;
    await c.ok('account.refresh');
    expect(readFileSync(path.join(c.dataDir, 'account.json'), 'utf8')).toBe(before);
    expect(service.requests.length).toBe(requests);
  });

  it('AP-8.desktop: the port closes when the daemon begins to stop, not after the agents', async () => {
    const service = await fakeAccounts();
    const d = await startDaemon(testConfig(await tempDir()), {
      keepAwake: () => {},
      account: { vault: fakeVault(), origin: service.origin },
    });
    const window = await connect(d.url, { token: TEST_TOKEN });
    await window.next();
    await window.call('account.refresh');
    const { result } = (await window.call('account.signIn')) as { result: { url: string } };
    const agents = gate();
    const sessions = d.ctx.sessions as unknown as { stopAll(): Promise<void> };
    const stopAll = sessions.stopAll.bind(sessions);
    sessions.stopAll = async () => {
      await agents.pass();
      await stopAll();
    };
    const stopping = d.stop();
    await agents.reached;
    expect((await bring(service.login(result.url))).status).toBe(0);
    const now = (await window.call('account.status')) as { result: AccountStatus };
    expect(now.result).toMatchObject({ state: 'out' });
    expect(service.asked('/api/token')).toBe(0);
    agents.go();
    await stopping;
  });
});
