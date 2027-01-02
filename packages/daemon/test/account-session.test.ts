import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type AccountStatus, DESKTOP_ONLY_TOPICS, envVar, KEEP_ACCOUNT_ARG, METHODS } from '@aieditor/shared';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { startDaemon } from '../src/daemon.ts';
import { accountDeps } from '../src/modules/account/index.ts';
import { sealer } from '../src/modules/remote/index.ts';
import { accountDisk } from './support/accountDisk.ts';
import { accountComputer, bring, DAY, fakeAccounts, person, type Reply } from './support/accountService.ts';
import { fakeVault, gate } from './support/accountVault.ts';
import { device, TEST_TOKEN, testConfig } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';
import { connect } from './support/ws.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const fileOf = (c: { dataDir: string }) => path.join(c.dataDir, 'account.json');
const saved = (c: { dataDir: string }) => JSON.parse(readFileSync(fileOf(c), 'utf8'));
const brokenDisk = () => {
  const disk = accountDisk();
  onTestFinished(disk.restore);
  return disk;
};

describe('who may ask, and what they hear', () => {
  const methods = Object.keys(METHODS).filter((m) => m.startsWith('account.'));

  it('AP-9.desktop: no call and no event carries the session, the verifier, the code or the account ID', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    const heard: string[] = [];
    const callAll = async () => {
      for (const m of ['account.status', 'account.refresh', 'account.signIn'])
        heard.push(JSON.stringify(await c.call(m)));
    };
    await callAll();
    const form = service.login(await c.signIn());
    heard.push(JSON.stringify(await c.status()));
    const late = gate();
    service.state.reply = async (at, real) => {
      if (at === '/api/token') await late.pass();
      return real;
    };
    await bring(form);
    heard.push(JSON.stringify(await c.status()));
    late.go();
    await c.until('in');
    await callAll();
    const [session] = service.sessions;
    for (let i = 0; i < 2; i++) {
      heard.push(JSON.stringify(await c.leave()));
      if (!i) await c.signedIn();
    }
    const { verifier } = service.requests.find((r) => r.path === '/api/token')!.body;
    const all = heard.join() + JSON.stringify(c.events) + c.logged.join();
    for (const hidden of [session!, verifier!, form.code, person.user]) expect(all).not.toContain(hidden);
    expect(all).toContain(person.email);
    const own = c.events.filter((e) => e.topic === 'account.changed');
    expect(own.length).toBeGreaterThan(3);
    expect(own.every((e) => e.data === null)).toBe(true);
  });

  it('AP-9.desktop: a paired phone can call none of it, with full access either', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    await c.signedIn();
    const requests = service.requests.length;
    expect(methods.sort()).toEqual([
      'account.devices.add',
      'account.devices.remove',
      'account.refresh',
      'account.signIn',
      'account.signOut',
      'account.status',
      'account.subscribe',
      'account.subscribe.cancel',
      'account.subscription',
      'account.subscription.check',
    ]);
    const connected = { ...device, connect: new AbortController().signal };
    for (const caller of [
      device,
      { ...connected, connectScope: () => 'limited' as const },
      { ...connected, connectScope: () => 'full' as const },
    ])
      for (const m of methods)
        expect(await c.call(m, {}, caller), m).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(DESKTOP_ONLY_TOPICS.has('account.changed')).toBe(true);
    expect(service.requests.length).toBe(requests);
    expect(await c.status()).toMatchObject({ state: 'in' });
  });

  it('AP-9.desktop: a daemon without the desktop app has no account at all', async () => {
    const d = await startDaemon(testConfig(await tempDir()));
    onTestFinished(() => d.stop());
    const window = await connect(d.url, { token: TEST_TOKEN });
    await window.next();
    for (const m of ['account.status', 'account.refresh', 'account.signOut'])
      expect(await window.call(m, m === 'account.signOut' ? { number: 1 } : {})).toMatchObject({
        ok: true,
        result: null,
      });
    expect(await window.call('account.signIn')).toMatchObject({ ok: false, error: { code: 'unsupported' } });
  });
});

describe('where the secrets are', () => {
  /** Every file below the folder, temporary ones too. */
  const everything = (dir: string) =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => readFileSync(path.join(f.parentPath, f.name), 'utf8'))
      .join('\n');

  it('AP-10.desktop: only sealed, in account.json, through the daemon’s real server', async () => {
    const service = await fakeAccounts();
    const dataDir = await tempDir();
    const vault = fakeVault();
    const out = (['log', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m));
    onTestFinished(() => void vi.restoreAllMocks());
    const d = await startDaemon(
      { ...testConfig(dataDir), quiet: false },
      { keepAwake: () => {}, account: { vault, origin: service.origin } },
    );
    onTestFinished(() => d.stop());
    const window = await connect(d.url, { token: TEST_TOKEN });
    await window.next();
    await window.call('events.subscribe', { topics: ['account.changed'] });
    await window.call('account.refresh');
    const { result } = (await window.call('account.signIn')) as { result: { url: string } };
    const form = service.login(result.url);
    await bring(form);
    const state = async () => ((await window.call('account.status')) as { result: AccountStatus }).result;
    await eventually(async () => (await state()).state === 'in');
    expect(await window.event('account.changed')).toMatchObject({ data: null });
    const [session] = service.sessions;
    const { verifier } = service.requests.find((r) => r.path === '/api/token')!.body;
    const said = JSON.stringify(out.flatMap((s) => s.mock.calls));
    const seen = everything(dataDir) + said + JSON.stringify(window.events) + process.argv.join();
    for (const hidden of [session!, verifier!, form.code, form.state, person.user, person.email])
      expect(seen).not.toContain(hidden);
    const { sealed } = JSON.parse(readFileSync(path.join(dataDir, 'account.json'), 'utf8'));
    expect(await vault.open(sealed)).toContain(session);
    // The masked address is not plain ASCII, and would be found all the same.
    writeFileSync(path.join(dataDir, 'open.json'), JSON.stringify(person));
    expect(everything(dataDir)).toContain(person.email);
  });

  it.each(['asking', 'written', 'renamed'] as const)(
    'AP-10.desktop: a daemon killed while it is %s leaves no secret behind, and no half account',
    async (moment) => {
      const service = await fakeAccounts();
      const dataDir = await tempDir();
      const key = randomBytes(32);
      const asking = gate();
      if (moment === 'asking')
        service.state.reply = async (at) => {
          if (at === '/api/token') await asking.pass();
          return undefined;
        };
      const child = fork(
        fileURLToPath(new URL('./support/accountProcess.ts', import.meta.url)),
        [dataDir, service.origin, key.toString('hex'), ...(moment === 'asking' ? [] : [moment])],
        { execArgv: ['--conditions=development'], silent: true },
      );
      onTestFinished(() => void child.kill('SIGKILL'));
      let said = '';
      for (const stream of [child.stdout!, child.stderr!])
        stream.on('data', (part) => {
          said += part;
        });
      const [{ url }] = (await once(child, 'message')) as [{ url: string }];
      const window = await connect(url, { token: TEST_TOKEN });
      await window.next();
      await window.call('account.refresh');
      const form = service.login(
        ((await window.call('account.signIn')) as { result: { url: string } }).result.url,
      );
      if (moment !== 'asking') {
        child.send('stop there');
        expect((await once(child, 'message'))[0]).toEqual({ armed: moment });
      }
      const there = moment === 'asking' ? asking.reached : once(child, 'message');
      await bring(form);
      await there;
      child.kill('SIGKILL');
      await once(child, 'exit');
      const [session] = service.sessions;
      const { verifier } = service.requests.find((r) => r.path === '/api/token')!.body;
      for (const hidden of [session!, verifier!, form.code, form.state, person.user])
        expect(everything(dataDir) + said).not.toContain(hidden);
      const anew = await accountComputer(service, { dataDir, vault: fakeVault(key) });
      if (moment === 'renamed') expect(await anew.status()).toMatchObject({ state: 'in', stale: false });
      else {
        expect(await anew.status()).toEqual({ state: 'out', available: true });
        service.state.reply = undefined;
        await anew.signedIn();
      }
    },
  );

  it('AP-10.desktop: a development build keeps the session in memory and leaves the shared file alone', async () => {
    const service = await fakeAccounts();
    const installed = await accountComputer(service);
    await installed.signedIn();
    await installed.stop();
    const before = readFileSync(fileOf(installed), 'utf8');
    const dev = await accountComputer(service, { vault: 'memory', dataDir: installed.dataDir });
    expect(await dev.status()).toEqual({ state: 'out', available: false });
    await dev.signedIn();
    await dev.stop();
    expect(readFileSync(fileOf(installed), 'utf8')).toBe(before);
    const again = await accountComputer(service, { vault: 'memory', dataDir: installed.dataDir });
    expect(await again.status()).toMatchObject({ state: 'out' });
    await again.signedIn();
    await again.leave();
    expect(readFileSync(fileOf(installed), 'utf8')).toBe(before);
  });

  it('AP-10.desktop: only the desktop app’s own word makes a build an installed one', async () => {
    vi.stubEnv(envVar('PACKAGED'), '1');
    onTestFinished(() => void vi.unstubAllEnvs());
    const port = { postMessage() {}, on() {} };
    expect(accountDeps(port, ['electron', 'daemon.mjs']).vault).toBe('memory');
    expect(accountDeps(port, ['electron', 'daemon.mjs', KEEP_ACCOUNT_ARG]).vault).toMatchObject({
      seal: expect.any(Function),
    });
  });
});

describe('protected storage and signing out', () => {
  it('AP-11.desktop: without protected storage it refuses before the browser opens', async () => {
    const service = await fakeAccounts();
    const vault = fakeVault();
    vault.locked = true;
    const c = await accountComputer(service, { vault });
    await c.ok('account.refresh');
    const requests = service.requests.length;
    const refused = await c.call('account.signIn');
    expect(refused).toMatchObject({ ok: false, error: { code: 'unsupported' } });
    expect(JSON.stringify(refused)).not.toContain('Protected storage is unavailable');
    expect(await c.status()).toEqual({ state: 'out', why: 'unfinished', available: true });
    expect(service.requests.length).toBe(requests);
    expect(JSON.parse(readFileSync(fileOf(c), 'utf8')).sealed).toBeNull();
    vault.locked = false;
    await c.signedIn();
  });

  it('AP-11.desktop: keeps a locked session, opens it later, and can always replace or remove it', async () => {
    const service = await fakeAccounts();
    const vault = fakeVault();
    const c = await accountComputer(service, { vault });
    await c.signedIn();
    await c.stop();
    const saved = readFileSync(fileOf(c), 'utf8');
    vault.locked = true;
    const locked = await accountComputer(service, { vault, dataDir: c.dataDir });
    expect(await locked.status()).toMatchObject({ state: 'out', why: 'locked' });
    await locked.ok('account.refresh');
    expect(JSON.parse(readFileSync(fileOf(c), 'utf8')).sealed).toBe(JSON.parse(saved).sealed);
    vault.locked = false;
    expect(await locked.ok('account.refresh')).toMatchObject({ state: 'in', email: person.email });
    await locked.stop();

    // Another computer's key, or a record of another kind: it never opens again.
    const moved = await accountComputer(service, { dataDir: c.dataDir });
    expect(await moved.status()).toMatchObject({ state: 'out', why: 'locked' });
    await moved.signedIn();
    await moved.stop();
    const gone = await accountComputer(service, { dataDir: c.dataDir });
    expect(await gone.status()).toMatchObject({ state: 'out', why: 'locked' });
    expect(await gone.leave()).toEqual({ state: 'out', available: true });
    expect(JSON.parse(readFileSync(fileOf(c), 'utf8')).sealed).toBeNull();
  });

  it('AP-11.desktop: asks the system once for each action, and together for actions at once', async () => {
    const service = await fakeAccounts();
    const vault = fakeVault();
    const old = await accountComputer(service, { vault });
    await old.signedIn();
    await old.stop();
    vault.locked = true;
    vault.opened = 0;
    const c = await accountComputer(service, { vault, dataDir: old.dataDir });
    await c.ok('account.refresh');
    expect(vault.opened).toBe(1);
    await Promise.all([c.ok('account.refresh'), c.ok('account.refresh'), c.status()]);
    expect(vault.opened).toBe(2);
    await c.status();
    expect(vault.opened).toBe(2);
    await c.told();
    vault.locked = false;
    const now = await c.ok('account.refresh');
    expect(now).toMatchObject({ state: 'in' });
    expect(vault.opened).toBe(3);
    expect(await c.told()).toEqual([now]);
    await c.ok('account.refresh');
    expect(vault.opened).toBe(3);
  });

  it('AP-11.desktop: a file that is not ours never opens, and stays until somebody signs in or out', async () => {
    const service = await fakeAccounts();
    for (const text of ['', '{"sealed":', 'null', '[]', '{}', '{"sealed":1}', '"connect"']) {
      const dataDir = await tempDir();
      const file = path.join(dataDir, 'account.json');
      writeFileSync(file, text);
      const c = await accountComputer(service, { dataDir });
      expect(await c.status()).toMatchObject({ state: 'out', why: 'locked', available: false });
      await c.ok('account.refresh');
      expect(readFileSync(file, 'utf8')).toBe(text);
      if (text) await c.signedIn();
      else expect(await c.leave()).toEqual({ state: 'out', available: true });
      expect(saved(c).sealed === null).toBe(!text);
    }
  });

  it('AP-11.desktop: a file that can’t be read right now is not an empty one', async () => {
    const service = await fakeAccounts();
    const disk = brokenDisk();
    const vault = fakeVault();
    const old = await accountComputer(service, { vault });
    await old.signedIn();
    await old.stop();
    const before = readFileSync(fileOf(old), 'utf8');
    for (const code of ['EIO', 'EACCES', 'EMFILE']) {
      disk.noReads = code;
      const c = await accountComputer(service, { vault, dataDir: old.dataDir });
      expect(await c.ok('account.refresh')).toMatchObject({ state: 'out', why: 'locked', available: true });
      expect(await c.call('account.signIn')).toMatchObject({ ok: false, error: { code: 'conflict' } });
      expect(readFileSync(fileOf(c), 'utf8')).toBe(before);
      disk.noReads = undefined;
      expect(await c.ok('account.refresh')).toMatchObject({ state: 'in', email: person.email });
      expect(saved(c).sealed).toBe(JSON.parse(before).sealed);
      await c.stop();
    }
    // Signed out meanwhile: that holds once the file can be read.
    disk.noReads = 'EIO';
    const c = await accountComputer(service, { vault, dataDir: old.dataDir });
    await expect(c.leave()).rejects.toThrow('could not be saved');
    expect(await c.status()).toMatchObject({ state: 'leaving', stuck: true });
    expect(saved(c).sealed).not.toBeNull();
    disk.noReads = undefined;
    expect(await c.ok('account.refresh')).toEqual({ state: 'out', available: true });
    expect(saved(c).sealed).toBeNull();
  });

  it('AP-11.desktop: says once that signing in became possible, when the disk gives the file after all', async () => {
    const service = await fakeAccounts();
    const disk = brokenDisk();
    const vault = fakeVault();
    const old = await accountComputer(service, { vault });
    await old.signedIn();
    await old.stop();
    vault.locked = true;
    const c = await accountComputer(service, { vault, dataDir: old.dataDir });
    disk.noReads = 'EIO';
    expect(await c.status()).toMatchObject({ state: 'out', why: 'locked', available: false });
    disk.noReads = undefined;
    const now = { state: 'out', why: 'locked', available: true, number: await c.number() };
    expect(await c.ok('account.refresh')).toEqual(now);
    expect(await c.told()).toEqual([now]);
  });

  it.each([1, 9])(
    'AP-11.desktop: what the disk did not give (%i times) is not replaced by a guess',
    async (times) => {
      const service = await fakeAccounts();
      const disk = brokenDisk();
      const vault = fakeVault();
      const old = await accountComputer(service, { vault });
      await old.signedIn();
      await old.stop();
      const before = service.asked('/accounts.json');
      service.state.reply = () => 'lost';
      disk.noReads = 'EIO';
      disk.brokenReads = times;
      const c = await accountComputer(service, { vault, dataDir: old.dataDir });
      for (let i = 0; i < 2; i++)
        expect(await c.ok('account.refresh')).toMatchObject({ available: times === 1 });
      // Read at the second attempt, the last look at the list is known. Otherwise one question, and then a pause.
      expect(service.asked('/accounts.json') - before).toBe(times === 1 ? 0 : 1);
      disk.noReads = undefined;
      expect(await c.ok('account.refresh')).toMatchObject({ state: 'in', available: true });
      await c.stop();
      const anew = await accountComputer(service, { vault, dataDir: old.dataDir });
      expect(await anew.status()).toMatchObject({ state: 'in', available: true });
      expect(service.asked('/accounts.json') - before).toBe(times === 1 ? 0 : 1);
    },
  );

  it.each([
    { asked: null },
    { asked: { good: 'yesterday', tried: -1, failures: 0.5 } },
    { list: 7 },
    { list: undefined, asked: undefined },
  ])('AP-11.desktop: a bad time or count (%j) does not cost the session', async (bad) => {
    const service = await fakeAccounts();
    const vault = fakeVault();
    const old = await accountComputer(service, { vault });
    await old.signedIn();
    await old.stop();
    writeFileSync(fileOf(old), JSON.stringify({ ...saved(old), ...bad }));
    const c = await accountComputer(service, { vault, dataDir: old.dataDir });
    expect(await c.status()).toMatchObject({ state: 'in', email: person.email });
    expect(await c.ok('account.refresh')).toMatchObject({ state: 'in', stale: false, available: true });
  });

  it('AP-11.desktop: asks the system for the account’s own kind of record', async () => {
    const sent: { record?: string; operation: string }[] = [];
    let receive: (event: { data: unknown }) => void = () => {};
    const port = {
      postMessage(message: { id: string; operation: string; record?: string; value: string }) {
        sent.push(message);
        receive({ data: { type: 'connect.vault.reply', id: message.id, value: `<${message.value}>` } });
      },
      on: (_: 'message', r: typeof receive) => {
        receive = r;
      },
    };
    expect(await sealer(port, 'account').seal('a')).toBe('<a>');
    expect(await sealer(port).open('b')).toBe('<b>');
    expect(sent).toMatchObject([{ operation: 'seal', record: 'account' }, { operation: 'open' }]);
    expect(sent[1]).not.toHaveProperty('record');
  });

  it('AP-11.desktop: signing out removes the session here, and tells the service once', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    await c.signedIn();
    await c.told();
    const number = await c.number();
    const out = { state: 'out', available: true };
    // Two windows at once, and one that is late.
    const both = [c.ok('account.signOut', { number }), c.ok('account.signOut', { number })];
    expect(await Promise.all(both)).toEqual([out, out]);
    expect(saved(c).sealed).toBeNull();
    await eventually(() => service.sessions.size === 0);
    expect(await c.call('account.signOut', { number })).toMatchObject({ error: { code: 'conflict' } });
    await c.stop();
    expect(service.asked('/api/session/end')).toBe(1);
    expect(await c.told()).toEqual([{ state: 'leaving', number, stuck: false, available: true }, out]);
  });

  it('AP-11.desktop: signing out first thing after a start tells the service too', async () => {
    const service = await fakeAccounts();
    const vault = fakeVault();
    const old = await accountComputer(service, { vault });
    await old.signedIn();
    await old.stop();
    const c = await accountComputer(service, { vault, dataDir: old.dataDir });
    expect(await c.leave()).toEqual({ state: 'out', available: true });
    await eventually(() => service.sessions.size === 0);
    expect(service.asked('/api/session/end')).toBe(1);
    expect(saved(c).sealed).toBeNull();
  });

  it.each(['another write', 'the save', 'a save that fails'])(
    'AP-11.desktop: signing out tells the service at once, also while the disk is busy with %s',
    async (what) => {
      const service = await fakeAccounts();
      const disk = brokenDisk();
      const clock = { now: 20_000 * DAY };
      const c = await accountComputer(service, { now: () => clock.now });
      const busy = gate();
      let looking: Promise<unknown> | undefined;
      if (what === 'another write') {
        await c.signedIn();
        await c.told();
        clock.now += HOUR;
        disk.written = busy;
        looking = c.ok('account.refresh');
      } else {
        const form = service.login(await c.signIn());
        disk.written = busy;
        await bring(form);
      }
      await busy.reached;
      const number = await c.number();
      const leaving = c.leave();
      await eventually(() => service.sessions.size === 0);
      if (what === 'a save that fails') disk.noWrites = 'EIO';
      if (what === 'another write') {
        // The window knows it as early.
        expect(await c.told()).toEqual([{ state: 'leaving', number, stuck: false, available: true }]);
        expect(saved(c).sealed).not.toBeNull();
      } else expect(saved(c).sealed).toBeNull();
      busy.go();
      // Nothing is left here either way, so there is nothing to try again.
      expect(await leaving).toEqual({ state: 'out', available: true });
      await looking;
      expect(await c.status()).toEqual({ state: 'out', available: true });
      expect(saved(c).sealed).toBeNull();
      await c.stop();
      expect(service.asked('/api/session/end')).toBe(1);
    },
  );

  it('AP-11.desktop: signing out works without a network and with a service that hangs', async () => {
    const service = await fakeAccounts();
    const hanging = await accountComputer(service);
    await hanging.signedIn();
    service.state.reply = (at) => (at === '/api/session/end' ? new Promise<Reply>(() => {}) : undefined);
    const before = Date.now();
    expect(await hanging.leave()).toEqual({ state: 'out', available: true });
    expect(Date.now() - before).toBeLessThan(1000);
    // Closing waits a moment for it, not longer.
    await hanging.stop();
    expect(Date.now() - before).toBeLessThan(4000);

    service.state.reply = undefined;
    const c = await accountComputer(service);
    await c.signedIn();
    service.close();
    expect(await c.leave()).toEqual({ state: 'out', available: true });
    expect(JSON.parse(readFileSync(fileOf(c), 'utf8')).sealed).toBeNull();
    await c.stop();
    const anew = await accountComputer(service, { dataDir: c.dataDir });
    expect(await anew.status()).toEqual({ state: 'out', available: true });
  });

  it.each(['a person', 'the service'])(
    'AP-11.desktop: a session that %s ended goes at the next look, when the disk refused the first time',
    async (who) => {
      const service = await fakeAccounts();
      const disk = brokenDisk();
      const vault = fakeVault();
      const clock = { now: 20_000 * DAY };
      const c = await accountComputer(service, { vault, now: () => clock.now });
      await c.signedIn();
      disk.noWrites = 'ENOSPC';
      const out = { state: 'out', available: true };
      await c.told();
      if (who === 'a person') {
        const stays = { state: 'leaving', number: await c.number(), available: true };
        await expect(c.leave()).rejects.toThrow('could not be saved');
        expect(await c.told()).toEqual([
          { ...stays, stuck: false },
          { ...stays, stuck: true },
        ]);
        await eventually(() => service.sessions.size === 0);
      } else {
        service.sessions.clear();
        clock.now += DAY;
        expect(await c.ok('account.refresh')).toEqual({ ...out, why: 'ended' });
        expect(await c.told()).toEqual([{ ...out, why: 'ended' }]);
      }
      expect(saved(c).sealed).not.toBeNull();
      disk.noWrites = undefined;
      // The list is fresh, so nothing else is written now.
      const lists = service.asked('/accounts.json');
      expect(await c.ok('account.refresh')).toMatchObject(out);
      // Every window hears that nothing is left.
      expect((await c.told()).at(-1)).toMatchObject(out);
      expect(service.asked('/accounts.json')).toBe(lists);
      expect(saved(c).sealed).toBeNull();
      await c.stop();
      const anew = await accountComputer(service, { vault, dataDir: c.dataDir });
      expect(await anew.status()).toEqual(out);
    },
  );

  it.each([
    ['refresh', 'noReads'],
    ['signIn', 'noReads'],
    ['signOut', 'noReads'],
    ['signIn', 'noWrites'],
  ] as const)(
    'AP-11.desktop: %s finishes a sign-out that the disk refused (%s), and never opens the old session',
    async (next, broken) => {
      const service = await fakeAccounts();
      const disk = brokenDisk();
      const vault = fakeVault();
      const old = await accountComputer(service, { vault });
      await old.signedIn();
      await old.stop();
      const c = await accountComputer(service, { vault, dataDir: old.dataDir });
      disk[broken] = 'EIO';
      // The list is known from here on, and fresh.
      await c.ok('account.refresh');
      await expect(c.leave()).rejects.toThrow('could not be saved');
      expect(saved(c).sealed).not.toBeNull();
      disk[broken] = undefined;
      const opened = vault.opened;
      await (next === 'signOut' ? c.leave() : c.ok(`account.${next}`));
      expect(saved(c).sealed).toBeNull();
      expect(vault.opened).toBe(opened);
      expect(await c.status()).toMatchObject({ state: next === 'signIn' ? 'waiting' : 'out' });
      await c.stop();
      const anew = await accountComputer(service, { vault, dataDir: old.dataDir });
      expect(await anew.status()).toEqual({ state: 'out', available: true });
    },
  );

  it('AP-11.desktop: signing out again after the disk refused it removes the session', async () => {
    const service = await fakeAccounts();
    const disk = brokenDisk();
    const c = await accountComputer(service);
    await c.signedIn();
    disk.noWrites = 'EACCES';
    for (let i = 0; i < 2; i++) await expect(c.leave()).rejects.toThrow('could not be saved');
    disk.noWrites = undefined;
    await c.leave();
    expect(saved(c).sealed).toBeNull();
    await c.stop();
    expect(service.asked('/api/session/end')).toBe(1);
  });
});
