import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { accountDisk } from './support/accountDisk.ts';
import { accountComputer, bring, DAY, fakeAccounts, person, type Reply } from './support/accountService.ts';
import { fakeVault, gate } from './support/accountVault.ts';
import { eventually } from './support/eventually.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const fileOf = (c: { dataDir: string }) => path.join(c.dataDir, 'account.json');
const saved = (c: { dataDir: string }) => JSON.parse(readFileSync(fileOf(c), 'utf8'));
const brokenDisk = () => {
  const disk = accountDisk();
  onTestFinished(disk.restore);
  return disk;
};

describe('when the service is asked', () => {
  /** An app whose clock the test moves, started again as often as it likes. */
  async function fast() {
    const service = await fakeAccounts();
    const vault = fakeVault();
    const clock = { now: 20_000 * DAY };
    const start = (dataDir?: string) => accountComputer(service, { vault, dataDir, now: () => clock.now });
    const first = await start();
    await first.signedIn();
    await first.stop();
    const requests = () => service.requests.length;
    return { service, clock, vault, start: () => start(first.dataDir), dataDir: first.dataDir, requests };
  }

  it('RQ-4.desktop: nothing is asked at a start, in 30 days of them', async () => {
    const t = await fast();
    const before = t.requests();
    for (let day = 0; day < 30; day++) {
      t.clock.now += DAY;
      const c = await t.start();
      expect(await c.status()).toMatchObject({ state: 'in' });
      await c.stop();
    }
    expect(t.requests()).toBe(before);
  });

  it('RQ-4.desktop: an app without an account reads no protected storage and writes no file', async () => {
    const service = await fakeAccounts();
    const vault = fakeVault();
    const seal = vi.spyOn(vault, 'seal');
    const open = vi.spyOn(vault, 'open');
    const c = await accountComputer(service, { vault });
    expect(existsSync(fileOf(c))).toBe(false);
    await c.status();
    await c.stop();
    expect(existsSync(fileOf(c))).toBe(false);
    expect(seal).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(service.requests).toEqual([]);
  });

  it('RQ-4.desktop: Settings opened every ten minutes for 30 days asks once a day, the list once an hour', async () => {
    const t = await fast();
    const lists = t.service.asked('/accounts.json');
    let c = await t.start();
    const steps = (30 * DAY) / (10 * MINUTE);
    for (let i = 1; i <= steps; i++) {
      t.clock.now += 10 * MINUTE;
      if (i % 500 === 0) {
        await c.stop();
        c = await t.start();
      }
      await Promise.all([c.ok('account.refresh'), c.ok('account.refresh')]);
    }
    expect(t.service.asked('/api/account')).toBe(30);
    expect(t.service.asked('/accounts.json') - lists).toBe(30 * 24);
  });

  it('RQ-4.desktop: asks at 24 hours and not a second before', async () => {
    const t = await fast();
    const c = await t.start();
    t.clock.now += DAY - 1000;
    await c.ok('account.refresh');
    expect(t.service.asked('/api/account')).toBe(0);
    t.clock.now += 1000;
    expect(await c.ok('account.refresh')).toMatchObject({ checkedAt: t.clock.now, stale: false });
    expect(t.service.asked('/api/account')).toBe(1);
  });

  const failures: [string, Reply][] = [
    ['no network', 'lost'],
    ['unavailable', { status: 503, body: { error: 'unavailable' } }],
    ['429', { status: 429, type: 'text/html', body: '<p>Slow down</p>' }],
    ['a 401 of somebody else', { status: 401, type: 'text/html', body: '<p>Sign in to this network</p>' }],
    ['a 401 with another word', { status: 401, body: { error: 'unauthorized' } }],
    ['nothing in it', { status: 200, body: {} }],
  ];
  it.each(failures)(
    'RQ-4.desktop: after %s it pauses longer each time and signs nobody out',
    async (_, reply) => {
      const t = await fast();
      t.service.state.reply = (at) => (at === '/api/account' ? reply : undefined);
      t.clock.now += DAY;
      const from = t.clock.now;
      const asked: number[] = [];
      let c = await t.start();
      for (let minute = 0; minute < 3 * 24 * 60; minute++) {
        // Starting again does not make it forget.
        if (minute % 1000 === 7) {
          await c.stop();
          c = await t.start();
        }
        const before = t.service.asked('/api/account');
        const status = await c.ok('account.refresh');
        expect(status).toMatchObject({ state: 'in', stale: true, checkedAt: from - DAY });
        if (t.service.asked('/api/account') > before) asked.push((t.clock.now - from) / MINUTE);
        t.clock.now += MINUTE;
      }
      expect(asked).toEqual([0, 1, 6, 36, 36 + 24 * 60, 36 + 48 * 60]);
      t.service.state.reply = undefined;
      t.clock.now += DAY;
      expect(await c.ok('account.refresh')).toMatchObject({ state: 'in', stale: false });
    },
  );

  it('RQ-4.desktop: only the service’s own word signs out, at the next question', async () => {
    const t = await fast();
    const c = await t.start();
    t.service.sessions.clear();
    await c.ok('account.refresh');
    expect(await c.status()).toMatchObject({ state: 'in' });
    t.clock.now += DAY;
    // Two at once share one question and its answer.
    for (const status of await Promise.all([c.ok('account.refresh'), c.ok('account.refresh')]))
      expect(status).toEqual({ state: 'out', why: 'ended', available: true });
    expect(t.service.asked('/api/account')).toBe(1);
    expect(JSON.parse(readFileSync(fileOf(c), 'utf8')).sealed).toBeNull();
    expect(t.service.asked('/api/session/end')).toBe(0);
    await c.signedIn();
  });

  it('RQ-4.desktop: the day begins with the answer, not when the session is sealed', async () => {
    const service = await fakeAccounts();
    const vault = fakeVault();
    const clock = { now: 20_000 * DAY };
    const c = await accountComputer(service, { vault, now: () => clock.now });
    vault.sealing = gate();
    await bring(service.login(await c.signIn()));
    await vault.sealing.reached;
    const answered = clock.now;
    clock.now += MINUTE;
    vault.sealing.go();
    expect(await c.until('in')).toMatchObject({ checkedAt: answered });
    clock.now = answered + DAY - 1;
    await c.ok('account.refresh');
    expect(service.asked('/api/account')).toBe(0);
    clock.now++;
    await c.ok('account.refresh');
    expect(service.asked('/api/account')).toBe(1);
  });

  it.each([true, false])(
    'RQ-4.desktop: a pause begins with the answer (good: %s), and a question without one is counted',
    async (good) => {
      const t = await fast();
      const c = await t.start();
      t.clock.now += DAY;
      const sent = t.clock.now;
      const answers = { '/api/account': gate(), '/accounts.json': gate() };
      t.service.state.reply = async (at) => {
        await answers[at as keyof typeof answers].pass();
        return good ? undefined : 'lost';
      };
      const looking = c.ok('account.refresh');
      await Promise.all(Object.values(answers).map((a) => a.reached));
      // What a daemon that dies now leaves behind.
      expect(saved(c)).toMatchObject({ asked: { tried: sent, failures: 1 }, list: { tried: sent } });
      t.clock.now += 9000;
      for (const a of Object.values(answers)) a.go();
      const now = await looking;
      expect(now).toMatchObject(good ? { checkedAt: sent + 9000 } : { stale: true });
      /** Questions about the session and for the list, so long after the answers. */
      const at = async (after: number) => {
        t.clock.now = sent + 9000 + after;
        await c.ok('account.refresh');
        return [t.service.asked('/api/account'), t.service.asked('/accounts.json')];
      };
      if (good) {
        expect(await at(HOUR - 1)).toEqual([1, 2]);
        expect(await at(HOUR)).toEqual([1, 3]);
        expect(await at(DAY - 1)).toEqual([1, 4]);
        expect(await at(DAY)).toEqual([2, 4]);
      } else {
        expect(await at(MINUTE - 1)).toEqual([1, 2]);
        expect(await at(MINUTE)).toEqual([2, 2]);
        expect(await at(HOUR - 1)).toEqual([3, 2]);
        expect(await at(HOUR)).toEqual([3, 3]);
      }
    },
  );

  it('RQ-4.desktop: a clock that goes back again and again never makes a pause shorter', async () => {
    const t = await fast();
    const c = await t.start();
    t.clock.now += DAY;
    t.service.state.reply = () => 'lost';
    await c.ok('account.refresh');
    const asked = () => [t.service.asked('/api/account'), t.service.asked('/accounts.json')];
    const before = asked();
    for (let i = 0; i < 5; i++) {
      t.clock.now -= 1000;
      expect(await c.ok('account.refresh')).toMatchObject({ state: 'in', stale: true });
    }
    t.clock.now += MINUTE - 1;
    await c.ok('account.refresh');
    expect(asked()).toEqual(before);
    t.clock.now += 1;
    await c.ok('account.refresh');
    expect(asked()).toEqual([before[0]! + 1, before[1]]);
    t.clock.now += HOUR - MINUTE;
    await c.ok('account.refresh');
    expect(asked()).toEqual([before[0]! + 2, before[1]! + 1]);
  });

  it('RQ-4.desktop: a clock that went back asks once and goes on, and never signs out', async () => {
    const t = await fast();
    const c = await t.start();
    t.clock.now -= 400 * DAY;
    for (let i = 0; i < 5; i++) expect(await c.ok('account.refresh')).toMatchObject({ state: 'in' });
    expect(t.service.asked('/api/account')).toBe(1);
    t.clock.now += 1000 * DAY;
    for (let i = 0; i < 5; i++) expect(await c.ok('account.refresh')).toMatchObject({ state: 'in' });
    expect(t.service.asked('/api/account')).toBe(2);
  });

  it('RQ-4.desktop: shows what the service says now, and keeps it', async () => {
    const t = await fast();
    const c = await t.start();
    t.service.state.person = { ...person, email: 'n•••@example.test', way: 'apple' };
    t.clock.now += DAY;
    const now = { state: 'in', email: 'n•••@example.test', way: 'apple' };
    expect(await c.ok('account.refresh')).toMatchObject(now);
    await c.stop();
    expect(await (await t.start()).status()).toMatchObject(now);
  });

  it.each(['sealed', 'written'])(
    'RQ-4.desktop: new details that can’t be %s are shown until the app closes, and asked about once a day',
    async (what) => {
      const t = await fast();
      const disk = brokenDisk();
      const c = await t.start();
      const first = await c.status();
      const email = 'n•••@example.test';
      t.service.state.person = { ...person, email };
      const broken = (on: boolean) => {
        if (what === 'sealed') t.vault.locked = on;
        else disk.noWrites = on ? 'ENOSPC' : undefined;
      };
      t.clock.now += DAY;
      const from = t.clock.now;
      broken(true);
      const asked: number[] = [];
      for (const minutes of [0, 1, 6, 36, 24 * 60 - 1, 24 * 60, 24 * 60 + 36, 48 * 60 - 1]) {
        t.clock.now = from + minutes * MINUTE;
        const before = t.service.asked('/api/account');
        // The same details a day later are still not the saved ones, so they are not confirmed either.
        expect(await c.ok('account.refresh')).toEqual({ ...first, email, stale: true });
        if (t.service.asked('/api/account') > before) asked.push(minutes);
      }
      expect(asked).toEqual([0, 24 * 60]);
      broken(false);
      t.clock.now = from + 2 * DAY;
      const now = { ...first, email, checkedAt: t.clock.now, stale: false };
      expect(await c.ok('account.refresh')).toEqual(now);
      await c.stop();
      expect(await (await t.start()).status()).toEqual({ ...now, number: expect.any(Number) });
    },
  );

  it('RQ-4.desktop: after a restart the saved details are back, and the pause is still a day', async () => {
    const t = await fast();
    const c = await t.start();
    const first = await c.status();
    t.service.state.person = { ...person, email: 'n•••@example.test' };
    t.clock.now += DAY;
    const answer = gate();
    t.service.state.reply = async (at) => {
      if (at === '/api/account') await answer.pass();
      return undefined;
    };
    const looking = c.ok('account.refresh');
    await answer.reached;
    t.vault.locked = true;
    t.clock.now += 9000;
    answer.go();
    await looking;
    await c.stop();
    t.vault.locked = false;
    const anew = await t.start();
    t.clock.now += DAY - 1;
    expect(await anew.ok('account.refresh')).toEqual({
      ...{ ...first, stale: true },
      number: expect.any(Number),
    });
    expect(t.service.asked('/api/account')).toBe(1);
    t.clock.now++;
    expect(await anew.ok('account.refresh')).toMatchObject({ email: 'n•••@example.test', stale: false });
  });

  it('RQ-4.desktop: details that changed back to the saved ones are confirmed', async () => {
    const t = await fast();
    const c = await t.start();
    const first = await c.status();
    t.service.state.person = { ...person, email: 'n•••@example.test' };
    t.clock.now += DAY;
    t.vault.locked = true;
    expect(await c.ok('account.refresh')).toMatchObject({ email: 'n•••@example.test', stale: true });
    t.service.state.person = { ...person };
    t.clock.now += DAY;
    expect(await c.ok('account.refresh')).toEqual({ ...first, checkedAt: t.clock.now });
  });

  it('RQ-4.desktop: new details and their time are written in one step', async () => {
    const t = await fast();
    const disk = brokenDisk();
    const c = await t.start();
    t.service.state.person = { ...person, email: 'n•••@example.test' };
    t.clock.now += DAY;
    // Its own write must not come in between.
    const list = gate();
    t.service.state.reply = async (at) => {
      if (at === '/accounts.json') await list.pass();
      return undefined;
    };
    t.vault.sealing = gate();
    await c.status();
    const looking = c.ok('account.refresh');
    await Promise.all([t.vault.sealing.reached, list.reached]);
    const before = saved(c);
    expect(before.asked).toEqual({ good: t.clock.now - DAY, tried: t.clock.now, failures: 1 });
    disk.renamed = gate();
    t.vault.sealing.go();
    await disk.renamed.reached;
    const after = saved(c);
    expect(after.sealed).not.toBe(before.sealed);
    expect(after.asked).toEqual({ good: t.clock.now, tried: t.clock.now, failures: 0 });
    expect(await c.told()).toEqual([]);
    disk.renamed.go();
    await c.news();
    const now = { email: 'n•••@example.test', checkedAt: t.clock.now, stale: false };
    expect(await c.told()).toMatchObject([now]);
    list.go();
    await looking;
  });

  it('RQ-4.desktop: tells the window after each answer', async () => {
    const t = await fast();
    const c = await t.start();
    await c.status();
    const look = async (reply: Reply | undefined) => {
      t.service.state.reply = (at) => (at === '/api/account' ? reply : undefined);
      t.clock.now += DAY;
      await c.ok('account.refresh');
      return c.told();
    };
    const now = () => ({ checkedAt: t.clock.now, stale: false });
    expect(await c.told()).toEqual([]);
    expect(await look(undefined)).toMatchObject([now()]);
    expect(await look('lost')).toMatchObject([{ stale: true }]);
    t.service.state.person = { ...person, email: 'n•••@example.test' };
    expect(await look(undefined)).toMatchObject([{ ...now(), email: 'n•••@example.test' }]);
    const ended = { state: 'out', why: 'ended', available: true };
    expect(await look({ status: 401, body: { error: 'session' } })).toEqual([ended]);
    t.service.state.open = {};
    expect(await look(undefined)).toEqual([{ ...ended, available: false }]);
    expect(await look(undefined)).toEqual([]);
  });

  it('RQ-4.desktop: a late answer about an older session changes nothing', async () => {
    const t = await fast();
    const c = await t.start();
    t.clock.now += DAY;
    const late = gate();
    t.service.state.reply = async (at) => {
      if (at !== '/api/account') return undefined;
      await late.pass();
      return { status: 401, body: { error: 'session' } };
    };
    const asking = c.ok('account.refresh');
    await eventually(() => t.service.asked('/api/account') === 1);
    await c.leave();
    const { url } = await c.ok<{ url: string }>('account.signIn');
    await bring(t.service.login(url));
    await c.until('in');
    late.go();
    expect(await asking).toMatchObject({ state: 'in' });
    expect(JSON.parse(readFileSync(fileOf(c), 'utf8')).sealed).not.toBeNull();
  });

  it('RQ-4.desktop: a look during another one asks about the account that has opened since', async () => {
    const t = await fast();
    t.service.sessions.clear();
    t.clock.now += DAY;
    t.vault.locked = true;
    const c = await t.start();
    const list = gate();
    t.service.state.reply = async (at) => {
      if (at === '/accounts.json') await list.pass();
      return undefined;
    };
    const lists = t.service.asked('/accounts.json');
    const first = c.ok('account.refresh');
    await list.reached;
    t.vault.locked = false;
    const second = c.ok('account.refresh');
    await eventually(() => t.service.asked('/api/account') === 1);
    list.go();
    const ended = { state: 'out', why: 'ended', available: true };
    expect(await Promise.all([first, second])).toEqual([ended, ended]);
    expect(t.service.asked('/accounts.json') - lists).toBe(1);
  });

  it('RQ-4.desktop: a look never waits for what was asked about an older session', async () => {
    const t = await fast();
    const c = await t.start();
    t.clock.now += DAY;
    t.service.state.person.email = 'n•••@example.test';
    const slow = gate();
    t.vault.sealing = slow;
    const older = c.ok('account.refresh');
    await slow.reached;
    await c.leave();
    expect(await c.ok('account.refresh')).toEqual({ state: 'out', available: true });
    t.vault.sealing = undefined;
    await c.signedIn();
    expect(await c.ok('account.refresh')).toMatchObject({ state: 'in', stale: false });

    // The older one ends while the newer one is asked about. That question is still shared.
    t.clock.now += DAY;
    const answer = gate();
    t.service.state.reply = async (at) => {
      if (at === '/api/account') await answer.pass();
      return undefined;
    };
    const before = c.ok('account.refresh');
    await answer.reached;
    slow.go();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const after = c.ok('account.refresh');
    await c.status();
    answer.go();
    await older;
    for (const status of await Promise.all([before, after]))
      expect(status).toMatchObject({ state: 'in', checkedAt: t.clock.now, stale: false });
    expect(t.service.asked('/api/account')).toBe(2);
  });

  it('RQ-4.desktop: nothing is asked about somebody who signed out while that was being noted', async () => {
    const t = await fast();
    const disk = brokenDisk();
    const c = await t.start();
    const number = await c.number();
    t.clock.now += DAY;
    disk.written = gate();
    const looking = c.ok('account.refresh');
    await disk.written.reached;
    const leaving = c.leave(number);
    disk.written.go();
    await Promise.all([looking, leaving]);
    expect(t.service.asked('/api/account')).toBe(0);
  });

  it('RQ-4.desktop: an unreachable service keeps the last list, and is asked again after an hour', async () => {
    const t = await fast();
    const c = await t.start();
    t.service.state.reply = () => 'lost';
    const before = t.service.asked('/accounts.json');
    for (const minutes of [60, 30, 29, 1]) {
      t.clock.now += minutes * MINUTE;
      expect(await c.ok('account.refresh')).toMatchObject({ available: true, state: 'in' });
    }
    expect(t.service.asked('/accounts.json') - before).toBe(2);
    t.service.state.reply = undefined;
    t.service.state.open = {};
    t.clock.now += HOUR;
    expect(await c.ok('account.refresh')).toMatchObject({ available: false, state: 'in' });
  });
});
