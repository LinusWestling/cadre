import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { AccountStore } from '../src/modules/account/store.ts';
import { accountDisk } from './support/accountDisk.ts';
import { accountComputer, bring, DAY, fakeAccounts } from './support/accountService.ts';
import { fakeVault, gate } from './support/accountVault.ts';
import { eventually, soon } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const other = 'n•••@example.test';
const fileOf = (c: { dataDir: string }) => path.join(c.dataDir, 'account.json');
const saved = (c: { dataDir: string }) => JSON.parse(readFileSync(fileOf(c), 'utf8'));
type Link = { url: string; number: number };

/** A computer on which nobody is signed in, with a disk, a vault and a clock that the test moves. */
async function computer() {
  const service = await fakeAccounts();
  const disk = accountDisk();
  onTestFinished(disk.restore);
  const vault = fakeVault();
  const clock = { now: 20_000 * DAY };
  const start = (dataDir?: string) => accountComputer(service, { vault, dataDir, now: () => clock.now });
  return { service, disk, vault, clock, start, c: await start() };
}

describe('Sign in, when something else has begun', () => {
  it.each(['written', 'renamed'] as const)(
    'AP-8.desktop: takes back the sign-in before it that is being saved (%s), as Cancel does',
    async (moment) => {
      const { service, disk, c } = await computer();
      const form = service.login(await c.signIn());
      const here = gate();
      disk[moment] = here;
      await bring(form);
      await here.reached;
      const older = await c.number();
      await c.told();
      const pressed = c.ok<Link>('account.signIn');
      // The service and the window hear it at once. Only the disk has to be waited for.
      await eventually(() => service.sessions.size === 0);
      expect(await c.status()).toEqual({ state: 'leaving', number: older, stuck: false, available: true });
      disk[moment] = undefined;
      here.go();
      const { url, number } = await pressed;
      expect(saved(c).sealed).toBeNull();
      expect(await c.status()).toEqual({ state: 'waiting', number, url, available: true });
      expect((await c.told()).map((t) => t.state)).not.toContain('in');
      expect(service.asked('/api/session/end')).toBe(1);
      service.state.person.email = other;
      await bring(service.login(url));
      expect(await c.until('in')).toMatchObject({ number, email: other });
    },
  );

  it('AP-11.desktop: is refused while a sign-out is still saved and the disk refuses to remove it', async () => {
    const { disk, c } = await computer();
    await c.signedIn();
    const number = await c.number();
    disk.noWrites = 'ENOSPC';
    await expect(c.leave()).rejects.toThrow('could not be saved');
    const stuck = { state: 'leaving', number, stuck: true, available: true };
    await c.told();
    expect(await c.call('account.signIn')).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await c.status()).toEqual(stuck);
    // No window saw anything else in between.
    expect(await c.told()).toEqual([]);
    disk.noWrites = undefined;
    await c.ok('account.signIn');
    expect(saved(c).sealed).toBeNull();
    expect(await c.status()).toMatchObject({ state: 'waiting' });
  });

  it('AP-11.desktop: a sign-in that waits does not hide that what was locked could not be removed', async () => {
    const { disk, vault, start, c } = await computer();
    await c.signedIn();
    await c.stop();
    vault.locked = true;
    const anew = await start(c.dataDir);
    const number = await anew.number();
    vault.locked = false;
    vault.open = () => Promise.reject(new Error('not yet'));
    const { url } = await anew.ok<Link>('account.signIn');
    disk.noWrites = 'EIO';
    await expect(anew.leave(number)).rejects.toThrow('could not be saved');
    expect(await anew.status()).toEqual({ state: 'leaving', number, stuck: true, available: true });
    disk.noWrites = undefined;
    expect(await anew.leave(number)).toMatchObject({ state: 'waiting', url });
  });

  it.each(['saved', 'cancelled', 'not saved'])(
    'AP-11.desktop: nor does one that is being saved, before it has taken the place of that (then: %s)',
    async (how) => {
      const { service, disk, vault, start, c } = await computer();
      await c.signedIn();
      await c.stop();
      vault.open = () => Promise.reject(new Error('not yet'));
      const anew = await start(c.dataDir);
      const old = await anew.number();
      const { url, number } = await anew.ok<Link>('account.signIn');
      disk.noWrites = 'ENOSPC';
      await expect(anew.leave(old)).rejects.toThrow('could not be saved');
      disk.noWrites = undefined;
      const stuck = { state: 'leaving', number: old, stuck: true, available: true };
      await anew.told();
      const held = gate();
      disk.written = held;
      service.state.person.email = other;
      await bring(service.login(url));
      await held.reached;
      expect(await anew.status()).toEqual(stuck);
      const ending = how === 'cancelled' ? anew.leave(number) : undefined;
      expect(await anew.status()).toEqual(stuck);
      const before = await anew.told();
      expect(before).toEqual(before.map(() => stuck));
      disk.written = undefined;
      if (how === 'not saved') disk.noWrites = 'EIO';
      held.go();
      await ending;
      if (how === 'saved') expect(await anew.until('in')).toMatchObject({ number, email: other });
      if (how === 'cancelled') expect(await anew.status()).toEqual({ state: 'out', available: true });
      if (how !== 'not saved') return;
      await anew.news();
      expect(await anew.told()).toEqual([stuck]);
      expect(await anew.status()).toEqual(stuck);
    },
  );

  it('AP-11.desktop: what is locked keeps its number and its way out after a sign-in that failed', async () => {
    const { vault, start, c } = await computer();
    await c.signedIn();
    await c.stop();
    vault.locked = true;
    const anew = await start(c.dataDir);
    const locked = { state: 'out', why: 'locked', number: await anew.number(), available: true };
    expect(await anew.call('account.signIn')).toMatchObject({ ok: false });
    for (let i = 0; i < 2; i++) expect(await anew.ok('account.refresh')).toEqual(locked);
    expect(await anew.leave()).toEqual({ state: 'out', available: true });
    expect(saved(anew).sealed).toBeNull();
  });
});

describe('a read for the list that hangs', () => {
  /** The app starts again on a disk that fails twice. Then the question for the list reads the file and hangs there. */
  async function hanging(moment: 'reading' | 'read', signedIn: boolean) {
    const all = await computer();
    const { disk, start, c } = all;
    await c.signedIn();
    if (!signedIn) await c.leave();
    await c.stop();
    const anew = await start(c.dataDir);
    const held = gate();
    // Before closing, which would wait for it.
    onTestFinished(held.go);
    Object.assign(disk, { noReads: 'EIO', brokenReads: 2 });
    const number = await anew.number();
    let reads = 0;
    // The look at what is saved fails before it gives anything.
    const which = moment === 'reading' ? 2 : 1;
    disk[moment] = { ...held, pass: () => (++reads === which ? held.pass() : Promise.resolve()) };
    const looking = anew.ok('account.refresh');
    await held.reached;
    return { ...all, anew, number, held, looking };
  }

  it.each(['reading', 'read'] as const)(
    'AP-8.desktop: holds up no sign-out with the number of what is locked (%s)',
    async (moment) => {
      const { service, anew, number, held, looking } = await hanging(moment, true);
      const out = { state: 'out', available: true };
      expect(await soon(anew.leave(number), 'the sign-out')).toEqual(out);
      expect(saved(anew).sealed).toBeNull();
      await eventually(() => service.sessions.size === 0);
      // What it read before that changes nothing any more.
      held.go();
      expect(await looking).toEqual(out);
      expect(saved(anew).sealed).toBeNull();
    },
  );

  it.each(['reading', 'read'] as const)('AP-8.desktop: holds up no sign-in (%s)', async (moment) => {
    const { service, anew, held, looking } = await hanging(moment, false);
    const { url, number } = await soon(anew.ok<Link>('account.signIn'), 'the link');
    await bring(service.login(url));
    const signedIn = await anew.until('in');
    expect(signedIn).toMatchObject({ number });
    const before = saved(anew);
    expect(before.sealed).not.toBeNull();
    held.go();
    expect(await looking).toEqual(signedIn);
    expect(saved(anew)).toEqual(before);
  });

  it('AP-8.desktop: when the note about it hangs instead, the service still hears a sign-out at once', async () => {
    const { service, disk, start, c } = await computer();
    await c.signedIn();
    await c.stop();
    const anew = await start(c.dataDir);
    const held = gate();
    onTestFinished(held.go);
    Object.assign(disk, { noReads: 'EIO', brokenReads: 3 });
    const number = await anew.number();
    let reads = 0;
    // The look at what is saved, the question for the list, and then its note.
    disk.reading = { ...held, pass: () => (++reads === 3 ? held.pass() : Promise.resolve()) };
    const looking = anew.ok('account.refresh');
    await held.reached;
    const leaving = anew.leave(number);
    await eventually(() => service.sessions.size === 0);
    expect(await anew.status()).toMatchObject({ state: 'leaving', number, stuck: false });
    held.go();
    expect(await leaving).toEqual({ state: 'out', available: true });
    await looking;
    expect(saved(anew).sealed).toBeNull();
  });
});

describe('closing, while the disk hangs longer than it waits', () => {
  /** Closes, and does not wait the three seconds. */
  const closed = async (c: { stop(): Promise<void> }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const stopping = c.stop();
    await vi.advanceTimersByTimeAsync(3000);
    vi.useRealTimers();
    await stopping;
  };
  const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

  it.each(['the same details', 'new details'])(
    'AP-8.desktop: %s that were queued behind it are not written any more',
    async (what) => {
      const { service, disk, clock, c } = await computer();
      await c.signedIn();
      if (what === 'new details') service.state.person.email = other;
      clock.now += DAY;
      const list = gate();
      const account = gate();
      service.state.reply = async (at) => {
        await (at === '/accounts.json' ? list : account).pass();
        return undefined;
      };
      const looking = c.ok('account.refresh');
      await Promise.all([list.reached, account.reached]);
      const held = gate();
      disk.written = held;
      list.go();
      await held.reached;
      account.go();
      await pause();
      await closed(c);
      disk.written = undefined;
      held.go();
      await looking;
      expect(saved(c).asked).toMatchObject({ good: clock.now - DAY, failures: 1 });
    },
  );

  it('AP-8.desktop: a sign-in whose save waits behind it is finished', async () => {
    const { service, disk, clock, c } = await computer();
    const form = service.login(await c.signIn());
    clock.now += HOUR;
    const held = gate();
    disk.written = held;
    const looking = c.ok('account.refresh');
    await held.reached;
    await bring(form);
    await eventually(() => service.sessions.size === 1);
    await pause();
    const stopping = c.stop();
    held.go();
    await Promise.all([stopping, looking]);
    expect(saved(c).sealed).not.toBeNull();
    expect(service.sessions.size).toBe(1);
  });

  it('AP-8.desktop: the store refuses a read and a note, whoever asks', async () => {
    const dataDir = await tempDir();
    const store = new AccountStore(fakeVault(), dataDir, () => {});
    store.close();
    await expect(store.load()).rejects.toThrow();
    await store.note({ list: { tried: 1, open: true } });
    expect([store.readable, store.available]).toEqual([false, false]);
    expect(existsSync(fileOf({ dataDir }))).toBe(false);
  });

  it('AP-8.desktop: no read starts any more', async () => {
    const { service, disk, c } = await computer();
    disk.noReads = 'EIO';
    await c.status();
    const held = gate();
    let reads = 0;
    disk.reading = {
      ...held,
      // The first is the look at what is saved. The second belongs to the question for the list.
      pass: () => (++reads === 1 ? Promise.resolve() : held.pass()),
    };
    const looking = c.ok('account.refresh');
    await held.reached;
    await closed(c);
    const before = reads;
    held.go();
    await looking;
    expect(reads).toBe(before);
    expect(existsSync(fileOf(c))).toBe(false);
    expect(service.requests).toEqual([]);
  });

  it('AP-8.desktop: a note whose own read lets go by then is not written', async () => {
    const { service, disk, c } = await computer();
    disk.noReads = 'EIO';
    await c.status();
    const held = gate();
    let reads = 0;
    // The look at what is saved, the question for the list, and then its note.
    disk.reading = { ...held, pass: () => (++reads < 3 ? Promise.resolve() : held.pass()) };
    const looking = c.ok('account.refresh');
    await held.reached;
    await closed(c);
    disk.noReads = undefined;
    held.go();
    await looking;
    expect(reads).toBe(3);
    expect(existsSync(fileOf(c))).toBe(false);
    expect(service.requests).toEqual([]);
  });

  const details = { sealed: 'newer', asked: { good: 1, tried: 1, failures: 0 } };
  /** Every way into the file, each with its own part to write or none. */
  const ways: Record<string, (store: AccountStore) => Promise<unknown>> = {
    load: (store) => store.load(),
    open: (store) => store.open(new AbortController().signal),
    finishRemoval: (store) => store.finishRemoval(),
    note: (store) => store.note({ list: { tried: 1, open: false } }),
    'note of nothing': (store) => store.note(() => undefined),
    replace: (store) => store.replace(details),
    remove: (store) => store.remove(),
  };
  it.each(Object.keys(ways).flatMap((way) => [true, false].map((closes) => [way, closes] as const)))(
    'AP-8.desktop: once a removal is owed, the read of `%s` makes up for it (closed by then: %s)',
    async (way, closes) => {
      const { disk, c } = await computer();
      await c.signedIn();
      await c.stop();
      const before = saved(c);
      disk.noReads = 'EIO';
      const store = new AccountStore(fakeVault(), c.dataDir, () => {});
      expect(await store.remove()).toBe(false);
      disk.noReads = undefined;
      disk.reading = gate();
      const using = ways[way]!(store).catch(() => {});
      await disk.reading.reached;
      if (closes) store.close();
      const settled = store.settled();
      disk.reading.go();
      // Closing waits for no more than this.
      await settled;
      if (closes) expect(saved(c)).toEqual({ ...before, sealed: null });
      else expect(saved(c).sealed).toBe(way === 'replace' ? 'newer' : null);
      expect(store.owed).toBe(false);
      await using;
    },
  );

  it.each([true, false])(
    'AP-8.desktop: also a read that began before the removal was owed (closed by then: %s)',
    async (closes) => {
      const { disk, c } = await computer();
      await c.signedIn();
      await c.stop();
      const before = saved(c);
      const store = new AccountStore(fakeVault(), c.dataDir, () => {});
      const held = gate();
      disk.read = held;
      const reading = store.load();
      await held.reached;
      disk.noReads = 'EIO';
      expect(await soon(store.remove(), 'the removal')).toBe(false);
      if (closes) store.close();
      const settled = store.settled();
      held.go();
      await settled;
      expect(saved(c)).toEqual({ ...before, sealed: null });
      expect(store.owed).toBe(false);
      await reading;
    },
  );

  /** What somebody presses while a removal is owed, and how often it reads the file as long as the disk fails. */
  const presses = { 'account.refresh': 4, 'account.signIn': 2, 'account.signOut': 2 };
  const reads = Object.entries(presses).flatMap(([press, count]) =>
    Array.from({ length: count }, (_, i) => [press, i + 1] as const),
  );
  const moments = ['a recent list', 'an old list'].flatMap((list) =>
    [false, true].map((late) => [list, late] as const),
  );
  it.each(reads.flatMap((read) => moments.map((moment) => [...read, ...moment] as const)))(
    'AP-8.desktop: the app closes during %s, read %i, with %s: only the removal is written (after the wait: %s)',
    async (press, held, list, late) => {
      const { service, disk, clock, start, c } = await computer();
      await c.signedIn();
      await c.stop();
      const before = saved(c);
      if (list === 'an old list') clock.now += DAY;
      const anew = await start(c.dataDir);
      disk.noReads = 'EIO';
      const number = await anew.number();
      await expect(anew.leave(number)).rejects.toThrow('could not be saved');
      const here = gate();
      let count = 0;
      disk.reading = { ...here, pass: () => (++count === held ? here.pass() : Promise.resolve()) };
      const pressed = anew.call(press, press === 'account.signOut' ? { number } : {});
      await here.reached;
      const requests = service.requests.length;
      const stopping = late ? closed(anew) : anew.stop();
      if (late) await stopping;
      disk.noReads = undefined;
      here.go();
      await stopping;
      if (!late) expect(saved(c).sealed).toBeNull();
      await pressed;
      // The last read is for the answer about the list. That the list was asked for counted before the app closed.
      const asked = press === 'account.refresh' && held === 4 && { list: { tried: clock.now, open: true } };
      expect(saved(c)).toEqual({ ...before, ...asked, sealed: null });
      expect([count, service.requests.length]).toEqual([held, requests]);
      expect(await (await start(c.dataDir)).status()).toEqual({ state: 'out', available: true });
    },
  );
});

describe('when an answer came', () => {
  it('RQ-4.desktop: a slow disk does not make the pause after a failure longer', async () => {
    const { service, disk, clock, c } = await computer();
    await c.signedIn();
    clock.now += DAY;
    const list = gate();
    const account = gate();
    service.state.reply = async (at) => {
      await (at === '/accounts.json' ? list : account).pass();
      return 'lost' as const;
    };
    const looking = c.ok('account.refresh');
    await Promise.all([list.reached, account.reached]);
    const answered = clock.now;
    const held = gate();
    disk.written = held;
    list.go();
    await held.reached;
    account.go();
    await new Promise((resolve) => setTimeout(resolve, 50));
    clock.now += 50_000;
    disk.written = undefined;
    held.go();
    await looking;
    expect(saved(c)).toMatchObject({ asked: { tried: answered, failures: 1 }, list: { tried: answered } });
    clock.now = answered + MINUTE;
    await c.ok('account.refresh');
    expect(service.asked('/api/account')).toBe(2);
  });

  it('RQ-4.desktop: nor does a slow password question the day after details that can’t be kept', async () => {
    const { service, vault, clock, c } = await computer();
    await c.signedIn();
    service.state.person.email = other;
    clock.now += DAY;
    const answered = clock.now;
    vault.sealing = gate();
    const looking = c.ok('account.refresh');
    await vault.sealing.reached;
    clock.now += 55_000;
    vault.locked = true;
    vault.sealing.go();
    await looking;
    expect(saved(c).asked.tried).toBe(answered);
    clock.now = answered + DAY;
    await c.ok('account.refresh');
    expect(service.asked('/api/account')).toBe(2);
  });

  it('RQ-4.desktop: nor does it make the hour of the list longer', async () => {
    const { service, disk, clock, c } = await computer();
    await c.signedIn();
    clock.now += DAY;
    const list = gate();
    const account = gate();
    service.state.reply = async (at) => {
      await (at === '/accounts.json' ? list : account).pass();
      return undefined;
    };
    const looking = c.ok('account.refresh');
    await Promise.all([list.reached, account.reached]);
    const answered = clock.now;
    const held = gate();
    disk.written = held;
    account.go();
    await held.reached;
    list.go();
    await new Promise((resolve) => setTimeout(resolve, 50));
    clock.now += 50_000;
    disk.written = undefined;
    held.go();
    await looking;
    expect(saved(c).list).toEqual({ tried: answered, open: true });
    const before = service.asked('/accounts.json');
    clock.now = answered + HOUR;
    await c.ok('account.refresh');
    expect(service.asked('/accounts.json')).toBe(before + 1);
  });
});
