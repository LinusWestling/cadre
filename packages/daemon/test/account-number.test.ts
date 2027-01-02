import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { accountDisk } from './support/accountDisk.ts';
import { accountComputer, bring, DAY, fakeAccounts, person } from './support/accountService.ts';
import { fakeVault, gate } from './support/accountVault.ts';
import { eventually } from './support/eventually.ts';

const HOUR = 60 * 60_000;
const fileOf = (c: { dataDir: string }) => path.join(c.dataDir, 'account.json');
const saved = (c: { dataDir: string }) => JSON.parse(readFileSync(fileOf(c), 'utf8'));
const brokenDisk = () => {
  const disk = accountDisk();
  onTestFinished(disk.restore);
  return disk;
};
const over = { ok: false, error: { code: 'conflict', message: 'This sign-in is over.' } };
const unsaved = 'could not be saved';
const other = 'n•••@example.test';

/** Somebody signed in, and the disk as the test wants it. */
async function signedIn() {
  const service = await fakeAccounts();
  const disk = brokenDisk();
  const vault = fakeVault();
  const clock = { now: 20_000 * DAY };
  const start = (dataDir?: string) => accountComputer(service, { vault, dataDir, now: () => clock.now });
  const c = await start();
  await c.signedIn();
  await c.told();
  return { service, disk, vault, clock, c, number: await c.number(), again: () => start(c.dataDir) };
}

describe('which sign-in a press is about', () => {
  it('AP-11.desktop: a press about one that is over never ends the next one', async () => {
    const { service, c, number } = await signedIn();
    await c.leave();
    service.state.person.email = other;
    await c.signedIn();
    expect(await c.call('account.signOut', { number })).toMatchObject(over);
    expect(await c.status()).toMatchObject({ state: 'in', email: other });
    expect(service.sessions.size).toBe(1);
    expect(saved(c).sealed).not.toBeNull();
  });

  it('AP-11.desktop: trying a failed sign-out again does not end who signed in since', async () => {
    const { service, disk, c, number } = await signedIn();
    disk.noWrites = 'ENOSPC';
    await expect(c.leave()).rejects.toThrow(unsaved);
    disk.noWrites = undefined;
    service.state.person.email = other;
    await c.signedIn();
    expect(await c.call('account.signOut', { number })).toMatchObject(over);
    expect(await c.status()).toMatchObject({ state: 'in', email: other });
  });

  it('AP-8.desktop: Cancel about an older sign-in leaves the newer one waiting', async () => {
    const service = await fakeAccounts();
    const c = await accountComputer(service);
    await c.signIn();
    const number = await c.number();
    const url = await c.signIn();
    expect(await c.call('account.signOut', { number })).toMatchObject(over);
    expect(await c.status()).toMatchObject({ state: 'waiting', url });
    await bring(service.login(url));
    await c.until('in');
  });

  it('AP-8.desktop: keeps its number from the link until it is gone, and no daemon gives it again', async () => {
    const service = await fakeAccounts();
    const vault = fakeVault();
    const c = await accountComputer(service, { vault });
    await c.ok('account.refresh');
    const { url, number } = await c.ok<{ url: string; number: number }>('account.signIn');
    expect(await c.status()).toMatchObject({ state: 'waiting', number });
    await bring(service.login(url));
    expect(await c.until('in')).toMatchObject({ number });
    await c.stop();
    vault.locked = true;
    const anew = await accountComputer(service, { vault, dataDir: c.dataDir });
    expect(await anew.status()).toMatchObject({ state: 'out', why: 'locked' });
    const next = await anew.number();
    expect(next).not.toBe(number);
    vault.locked = false;
    expect(await anew.ok('account.refresh')).toMatchObject({ state: 'in', number: next });
  });

  it('AP-8.desktop: two daemons that have just started do not give the same number', async () => {
    const service = await fakeAccounts();
    const numbers = new Set<number>();
    for (let i = 0; i < 2; i++) {
      const c = await accountComputer(service);
      await c.signIn();
      numbers.add(await c.number());
    }
    expect(numbers.size).toBe(2);
  });

  it('AP-11.desktop: signing out of what is locked, while a new session takes its place, leaves that one', async () => {
    const { service, disk, vault, c, again } = await signedIn();
    await c.stop();
    vault.locked = true;
    const anew = await again();
    const number = await anew.number();
    vault.locked = false;
    vault.open = () => Promise.reject(new Error('not yet'));
    service.state.person.email = other;
    const form = service.login(await anew.signIn());
    disk.written = gate();
    await bring(form);
    await disk.written.reached;
    const leaving = anew.leave(number);
    disk.written.go();
    expect(await leaving).toMatchObject({ state: 'in', email: other });
    expect(saved(anew).sealed).not.toBeNull();
  });

  it('AP-11.desktop: signing out of what is locked leaves a new sign-in alone, and tells the service', async () => {
    const { service, vault, c, again } = await signedIn();
    await c.stop();
    vault.locked = true;
    const anew = await again();
    const number = await anew.number();
    const { open } = vault;
    vault.locked = false;
    vault.open = () => Promise.reject(new Error('not yet'));
    const url = await anew.signIn();
    vault.open = open;
    expect(await anew.leave(number)).toMatchObject({ state: 'waiting', url });
    await eventually(() => service.sessions.size === 0);
    expect(saved(anew).sealed).toBeNull();
    expect((await anew.told()).map((t) => t.state)).not.toContain('in');
    await bring(service.login(url));
    await anew.until('in');
  });
});

describe('what is still on this computer', () => {
  it('AP-11.desktop: every look says that it is still saved, until it is removed', async () => {
    const { service, disk, c, number } = await signedIn();
    const stuck = { state: 'leaving', number, stuck: true, available: true };
    disk.noWrites = 'ENOSPC';
    await expect(c.leave()).rejects.toThrow(unsaved);
    expect(await c.status()).toEqual(stuck);
    expect(await c.ok('account.refresh')).toEqual(stuck);
    // Trying again does not hide it meanwhile.
    await c.told();
    await expect(c.leave()).rejects.toThrow(unsaved);
    expect(await c.told()).toEqual([]);
    disk.noWrites = undefined;
    const out = { state: 'out', available: true };
    expect(await c.leave()).toEqual(out);
    expect(await c.told()).toEqual([out]);
    expect(service.asked('/api/session/end')).toBe(1);
  });

  it('AP-11.desktop: says so also where no account is offered any more', async () => {
    const { service, disk, clock, c, number } = await signedIn();
    service.state.open = {};
    clock.now += HOUR;
    expect(await c.ok('account.refresh')).toMatchObject({ state: 'in', available: false });
    disk.written = gate();
    const leaving = c.leave();
    await disk.written.reached;
    const now = { state: 'leaving', number, available: false };
    expect(await c.status()).toEqual({ ...now, stuck: false });
    disk.noWrites = 'EIO';
    disk.written.go();
    await expect(leaving).rejects.toThrow(unsaved);
    expect(await c.status()).toEqual({ ...now, stuck: true });
  });

  it('AP-11.desktop: a new sign-in takes its place, and one that was cancelled does not', async () => {
    const { disk, c, number } = await signedIn();
    disk.noWrites = 'EIO';
    await expect(c.leave()).rejects.toThrow(unsaved);
    await c.signIn();
    expect(await c.leave()).toEqual({ state: 'leaving', number, stuck: true, available: true });
    const url = await c.signIn();
    disk.noWrites = undefined;
    await c.ok('account.refresh');
    expect(saved(c).sealed).toBeNull();
    expect(await c.status()).toMatchObject({ state: 'waiting', url });
    expect(await c.leave()).toEqual({ state: 'out', available: true });
  });

  it('AP-8.desktop: a cancelled save that the disk does not give back is still saved, and nobody is in', async () => {
    const service = await fakeAccounts();
    const disk = brokenDisk();
    const c = await accountComputer(service);
    const form = service.login(await c.signIn());
    disk.renamed = gate();
    await bring(form);
    await disk.renamed.reached;
    const number = await c.number();
    await c.told();
    const leaving = c.leave(number);
    // Another window, at the same time. The service hears it once.
    const again = c.leave(number).catch(() => {});
    const now = { state: 'leaving', number, available: true };
    expect(await c.status()).toEqual({ ...now, stuck: false });
    await eventually(() => service.sessions.size === 0);
    disk.noWrites = 'EIO';
    disk.renamed.go();
    await expect(leaving).rejects.toThrow(unsaved);
    await again;
    expect(await c.status()).toEqual({ ...now, stuck: true });
    expect((await c.told()).map((t) => t.state)).not.toContain('in');
    disk.noWrites = undefined;
    expect(await c.leave()).toEqual({ state: 'out', available: true });
    expect(saved(c).sealed).toBeNull();
    await c.stop();
    expect(service.asked('/api/session/end')).toBe(1);
  });

  it('AP-11.desktop: names what is locked when a failed sign-in can’t be tried again', async () => {
    const { service, vault, clock, c, again } = await signedIn();
    await c.stop();
    vault.locked = true;
    const anew = await again();
    await anew.ok('account.refresh');
    expect(await anew.call('account.signIn')).toMatchObject({ ok: false });
    expect(await anew.status()).toMatchObject({ state: 'out', why: 'unfinished' });
    service.state.open = {};
    clock.now += HOUR;
    expect(await anew.ok('account.refresh')).toMatchObject({ why: 'locked', available: false });
  });
});

it('AP-8.desktop: a cancelled sign-in that was never saved did not fail because an older one still is', async () => {
  const { service, disk, c, number } = await signedIn();
  disk.noWrites = 'EIO';
  await expect(c.leave()).rejects.toThrow(unsaved);
  const form = service.login(await c.signIn());
  disk.written = gate();
  await bring(form);
  await disk.written.reached;
  const leaving = c.leave(await c.number());
  disk.written.go();
  expect(await leaving).toEqual({ state: 'leaving', number, stuck: true, available: true });
});

describe('a disk that gives the file late', () => {
  it('RQ-4.desktop: what it says then decides whether the list is asked for, and what the window shows', async () => {
    for (const who of ['somebody', 'nobody']) {
      const { service, disk, c, again } = await signedIn();
      if (who === 'nobody') await c.leave();
      await c.stop();
      const before = { asked: service.asked('/accounts.json'), list: saved(c).list };
      const anew = await again();
      disk.noReads = 'EIO';
      // Only the last read of the same look gives it.
      disk.brokenReads = 2;
      const now = await anew.ok('account.refresh');
      if (who === 'nobody') expect(now).toEqual({ state: 'out', available: true });
      else expect(now).toMatchObject({ state: 'in', email: person.email });
      expect(service.asked('/accounts.json')).toBe(before.asked);
      expect(saved(anew).list).toEqual(before.list);
      disk.restore();
    }
  });

  it('AP-8.desktop: writes nothing once the app has closed', async () => {
    const service = await fakeAccounts();
    const disk = brokenDisk();
    const c = await accountComputer(service);
    disk.noReads = 'EIO';
    disk.brokenReads = 2;
    await c.status();
    const late = gate();
    const reads = { left: 1 };
    disk.reading = { ...late, pass: () => (reads.left-- > 0 ? Promise.resolve() : late.pass()) };
    const looking = c.ok('account.refresh');
    await late.reached;
    await c.stop();
    late.go();
    await looking;
    expect(existsSync(fileOf(c))).toBe(false);
    expect(service.requests).toEqual([]);
  });
});
