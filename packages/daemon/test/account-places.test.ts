import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AccountSubscription } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { deviceOf, Installation, markOf, roomOf, standIn } from '../src/modules/account/device.ts';
import {
  alice,
  bob,
  claimsOf,
  DAY,
  fakeRoom,
  HOUR,
  MINUTE,
  madeUpTime,
  type Said,
  settled,
  signedIn,
  soldComputer,
  soldService,
  told,
  yearly,
} from './support/soldService.ts';
import { tempDir } from './support/tmp.ts';

/** Somebody has subscribed on this computer, and it is one of the devices. */
async function subscriber({ phones = [] as string[], tell = true } = {}) {
  const time = madeUpTime();
  const service = soldService();
  const room = fakeRoom();
  for (const [i, name] of phones.entries())
    room.pair(name, {
      createdAt: new Date(Date.now() - DAY).toISOString(),
      lastSeenAt: new Date(Date.now() - i * MINUTE).toISOString(),
      ...(tell ? { installation: told(name[0]!) } : {}),
    });
  const c = await soldComputer(service, { room });
  await c.open();
  service.subs.set(alice.user, [yearly()]);
  await c.ok('account.subscribe');
  await c.ok('account.subscription.check');
  return { time, service, room, c, now: () => c.ok<AccountSubscription>('account.subscription') };
}
const own = (letter: string) => deviceOf(alice.user, told(letter).value);
const other = (peer: string) => deviceOf(alice.user, standIn(`12D3KooW${peer}`));
const ids = (service: ReturnType<typeof soldService>, user = alice.user) =>
  (service.places.get(user) ?? []).map(({ id }) => id);

describe('how a device is called', () => {
  it('makes the names that the service and Connect agreed on', () => {
    expect(roomOf('3f0c9a5d7e21b8460fd2c6a94be7135088d1f27ac05e6b93417da8fc62e0b59d')).toBe(
      'fUP9GcCDK5ZJf04vBLaGQBTxwpultOFtuwbeYu0r45E',
    );
    expect(markOf(alice.user)).toBe('QTdCP47r');
    expect(markOf(bob.user)).toBe('qatwcFwa');
    const value = 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc';
    expect(deviceOf(alice.user, value)).toBe('Xhs4pWVsE_4-Bc6BrDoR63Nwyvf4W4E5d-Yt4SqCxi8');
    // Under another account nobody can tell that it is the same device.
    expect(deviceOf(bob.user, value)).toBe('SXjISBeAAcBFSXp_P7yLUq4B9PP-uVa1tiEggYz0xI4');
    expect(deviceOf(alice.user, standIn('12D3KooWMadeUpPeerOfAPhone'))).toBe(
      'XPfkWYEyarbDvEIqMhr7h6APgf2-xN3Bd-aQ6oPqGu4',
    );
  });

  it('is one device with Cadre and Cadre Beta, also when both start at the same moment', async () => {
    const folder = await tempDir();
    const apps = ['Cadre', 'Cadre Beta', 'Cadre'].map((name) => new Installation(path.join(folder, name)));
    const values = await Promise.all(apps.map((app) => app.value()));
    expect(new Set(values).size).toBe(1);
    expect(await new Installation(path.join(folder, 'Cadre Beta')).value()).toBe(values[0]);
    const { value } = JSON.parse(await readFile(path.join(folder, 'Cadre Device/device.json'), 'utf8'));
    expect(value).toBe(values[0]);
  });

  it('makes a new value where the file is damaged, and none on disk for a development build', async () => {
    const folder = await tempDir();
    await mkdir(path.join(folder, 'Cadre Device'));
    await writeFile(path.join(folder, 'Cadre Device/device.json'), '{"v":1,"val');
    const value = await new Installation(path.join(folder, 'Cadre')).value();
    expect(await new Installation(path.join(folder, 'Cadre')).value()).toBe(value);
    const memory = new Installation(null);
    expect(await memory.value()).toBe(await memory.value());
    expect(await memory.value()).not.toBe(value);
  });
});

describe('who gets a place', () => {
  it('adds this computer when somebody subscribes here, then its phones once, the last used first', async () => {
    const { service, room, c, now } = await subscriber({ phones: ['anna', 'bert', 'cleo'] });
    expect(ids(service)).toHaveLength(3);
    expect(ids(service).slice(1)).toEqual([own('a'), own('b')]);
    expect(room.brought.at(-1)!.routes).toEqual(['route-anna-0', 'route-bert-1']);
    expect(await now()).toMatchObject({
      place: true,
      devices: [{ here: true }, { name: 'anna' }, { name: 'bert' }],
      waiting: [{ deviceId: 'cleo' }],
    });
    // Once: nobody gets the free place by itself.
    await c.ok('account.devices.remove', { id: own('b') });
    expect(ids(service)).toHaveLength(2);
    expect(room.brought.at(-1)!.routes).toEqual(['route-anna-0']);
  });

  it('adds nobody where somebody only signs in, until they want Connect here', async () => {
    madeUpTime();
    const service = soldService();
    service.subs.set(alice.user, [yearly()]);
    const c = await soldComputer(service);
    await c.open();
    expect(ids(service)).toEqual([]);
    expect(await c.ok('account.subscription')).toMatchObject({ state: 'active', place: false });
    await c.ok('account.devices.add', {});
    expect(ids(service)).toHaveLength(1);
    expect(c.room.brought).toHaveLength(1);
  });

  it('adds a phone that is paired now, and waits a moment for its name', async () => {
    const { time, service, room, c, now } = await subscriber();
    const asked = service.asked('/proof');
    const phone = room.pair('dora');
    await c.changed();
    expect(service.asked('/proof')).toBe(asked);
    phone.installation = told('d');
    await c.changed();
    expect(ids(service)).toContain(own('d'));
    expect(service.asked('/proof')).toBe(asked + 1);
    // One that is too old to say it counts all the same.
    room.pair('emil');
    await c.changed();
    await time.pass(10_000, 1000);
    expect(ids(service)).toContain(other('emil'));
    expect((await now()).waiting).toEqual([]);
  });

  it('asks which one goes when all places are taken, and changes nothing before that', async () => {
    const { service, room, c, now } = await subscriber({ phones: ['anna', 'bert'] });
    room.pair('dora', { installation: told('d') });
    await c.changed();
    expect(ids(service)).not.toContain(own('d'));
    expect((await now()).waiting).toEqual([{ deviceId: 'dora', name: 'dora' }]);
    const brought = room.brought.length;
    await c.ok('account.devices.add', { deviceId: 'dora', replace: own('b') });
    expect(ids(service).slice(1)).toEqual([own('a'), own('d')]);
    expect(room.brought).toHaveLength(brought + 1);
    expect(room.brought.at(-1)!.routes.toSorted()).toEqual(['route-anna-0', 'route-dora-2']);
  });

  it('takes a list without the new one for an answer, when the one that should go was gone already', async () => {
    const { service, room, c } = await subscriber({ phones: ['anna', 'bert'] });
    room.pair('dora', { installation: told('d') });
    await c.changed();
    service.places.set(
      alice.user,
      service.places.get(alice.user)!.filter(({ id }) => id !== own('b')),
    );
    const after = await c.ok<AccountSubscription>('account.devices.add', {
      deviceId: 'dora',
      replace: own('b'),
    });
    expect(after.devices).toHaveLength(2);
    expect(after.waiting).toMatchObject([{ deviceId: 'dora' }, { deviceId: 'bert' }]);
  });
});

describe('a phone that somebody removes while the free places are still being given', () => {
  /** Somebody subscribes. This computer and anna have their places, and bert is next. */
  async function giving(reply: (service: ReturnType<typeof soldService>, real: () => Said) => Said) {
    const time = madeUpTime();
    const service = soldService();
    const room = fakeRoom();
    for (const name of ['bert', 'anna']) room.pair(name, { installation: told(name[0]!) });
    room.phones[0]!.lastSeenAt = new Date(Date.now() - MINUTE).toISOString();
    const c = await soldComputer(service, { room });
    await c.open();
    service.subs.set(alice.user, [yearly()]);
    service.reply = (_, body, real) => (body.add === own('b') ? reply(service, real) : real());
    await c.ok('account.subscribe');
    await c.ok('account.subscription.check');
    return { time, service, c };
  }

  it('does not get its place back after a pause', async () => {
    const { time, service, c } = await giving(() => ({ status: 503, body: { error: 'unavailable' } }));
    expect(ids(service).slice(1)).toEqual([own('a')]);
    await c.ok('account.devices.remove', { id: own('a') });
    service.reply = undefined;
    await time.pass(2 * HOUR, 5 * MINUTE);
    expect(ids(service)).not.toContain(own('a'));
  });

  it('does not get it back when that was on another computer, during the next request', async () => {
    const { time, service } = await giving((all, real) => {
      all.places.set(
        alice.user,
        all.places.get(alice.user)!.filter(({ id }) => id !== own('a')),
      );
      return real();
    });
    await time.pass(2 * HOUR, 5 * MINUTE);
    expect(ids(service).slice(1)).toEqual([own('b')]);
  });
});

describe('a phone that tells its own name', () => {
  it('keeps the place that it has under the other one', async () => {
    const { service, room, c } = await subscriber({ phones: ['anna'], tell: false });
    expect(ids(service)).toContain(other('anna'));
    const asked = service.asked('/proof');
    room.phones[0]!.installation = told('a');
    await c.changed();
    expect(service.bodies('/proof').slice(asked)).toMatchObject([
      { add: own('a'), replace: other('anna'), phones: `${own('a')}.ios` },
    ]);
    expect(ids(service).slice(1)).toEqual([own('a')]);
    await c.changed();
    expect(service.asked('/proof')).toBe(asked + 1);
  });

  it('gets none if somebody removed it meanwhile, and that is accepted', async () => {
    const { service, room, c, now } = await subscriber({ phones: ['anna'], tell: false });
    // On another computer, so nobody here has heard of it.
    service.places.set(alice.user, service.places.get(alice.user)!.slice(0, 1));
    room.phones[0]!.installation = told('a');
    await c.changed();
    await c.changed();
    expect(ids(service)).toHaveLength(1);
    expect((await now()).waiting).toMatchObject([{ deviceId: 'anna' }]);
    expect(room.brought.at(-1)!.routes).toEqual([]);
  });

  it('asks for no swap once the list says that the other name has no place', async () => {
    const { service, room, c } = await subscriber({ phones: ['anna'], tell: false });
    await c.ok('account.devices.remove', { id: other('anna') });
    const asked = service.asked('/proof');
    room.phones[0]!.installation = told('a');
    await c.changed();
    expect(service.bodies('/proof').slice(asked)).toMatchObject([{ add: '', replace: '' }]);
    expect(ids(service)).toHaveLength(1);
  });

  it('is swapped after a lost answer only if the list still has the other name', async () => {
    const { service, room, c } = await subscriber({ phones: ['anna'], tell: false });
    const asked = service.asked('/proof');
    service.reply = (_, body, real) => {
      const said = real();
      return body.replace ? 'lost' : said;
    };
    room.phones[0]!.installation = told('a');
    await c.changed();
    expect(
      service
        .bodies('/proof')
        .slice(asked)
        .map(({ add }) => add),
    ).toEqual([own('a'), '']);
    expect(ids(service).slice(1)).toEqual([own('a')]);
    expect(room.brought.at(-1)!.routes).toEqual(['route-anna-0']);
  });
});

describe('an answer that was lost', () => {
  it('reads the list and never adds a second time', async () => {
    const { time, service, room, c } = await subscriber();
    const asked = service.asked('/proof');
    // Nothing reached the service.
    service.reply = (_, body, real) => (body.add ? 'lost' : real());
    room.pair('dora', { installation: told('d') });
    await c.changed();
    service.reply = undefined;
    await time.pass(23 * HOUR, 5 * MINUTE);
    const bodies = service.bodies('/proof').slice(asked);
    expect(bodies.length).toBeGreaterThan(1);
    expect(bodies.filter(({ add }) => add)).toHaveLength(1);
    expect(ids(service)).not.toContain(own('d'));
  });

  it('tells the person who pressed the button, and only if it did not work', async () => {
    const { service, room, c } = await subscriber();
    room.pair('dora', { installation: told('d') });
    service.reply = (_, body, real) => (body.add ? 'lost' : real());
    await c.changed();
    await expect(c.ok('account.devices.add', { deviceId: 'dora' })).rejects.toThrow('didn’t work');
    service.reply = (_, body, real) => {
      const said = real();
      return body.add ? 'lost' : said;
    };
    await c.ok('account.devices.add', { deviceId: 'dora' });
    expect(ids(service)).toContain(own('d'));
  });
});

describe('what Connect gets', () => {
  it('has a higher number for every change of the phones, and one body for each number', async () => {
    const { time, service, room, c } = await subscriber({ phones: ['anna'] });
    room.pair('dora', { installation: told('d') });
    await c.changed();
    // Removed here.
    room.phones = room.phones.filter(({ name }) => name !== 'anna');
    await c.changed();
    // Paired again: the same device, and another route.
    const [dora] = room.phones;
    room.phones = [];
    await c.changed();
    room.pair('dora', { ...dora, route: 'route-dora-again' });
    room.says = 503;
    await c.changed();
    await time.pass(20 * MINUTE);
    room.says = 200;
    await time.pass(2 * HOUR);
    const bodies = new Map<number, Set<string>>();
    for (const { token, routes } of room.brought) {
      const { n, phones } = claimsOf(token);
      expect(routes.length).toBeLessThanOrEqual(phones);
      bodies.set(n, (bodies.get(n) ?? new Set()).add(JSON.stringify([token, routes])));
    }
    expect([...bodies.values()].every((one) => one.size === 1)).toBe(true);
    const numbers = room.brought.map(({ token }) => claimsOf(token).n);
    expect(numbers).toEqual(numbers.toSorted((a, b) => a - b));
    expect(new Set(room.brought.map(({ routes }) => routes.join())).size).toBeGreaterThan(3);
    expect(room.brought.at(-1)!.routes).toEqual(['route-dora-again']);
    // And it went there again only because it was not taken.
    expect(room.brought.length).toBeGreaterThan(bodies.size);
    expect(ids(service)).toContain(own('d'));
  });

  it('sends one request at a time, whatever happens meanwhile', async () => {
    const { service, room, c } = await subscriber({ phones: ['anna'] });
    let open = 0;
    let most = 0;
    service.reply = async (_, __, real) => {
      most = Math.max(most, ++open);
      await settled();
      open--;
      return real();
    };
    for (const name of ['dora', 'emil']) {
      room.pair(name, { installation: told(name[0]!) });
      c.bus.emit('devices.changed', []);
      c.bus.emit('connect.changed', { phones: 1 });
    }
    for (let i = 0; i < 20; i++) await settled();
    expect(most).toBe(1);
    expect(ids(service)).toHaveLength(3);
  });

  it('asks for a new proof when it does not want these phones, and not in a loop', async () => {
    const { time, service, room, c } = await subscriber({ phones: ['anna'] });
    room.says = 400;
    const asked = service.asked('/proof');
    room.pair('dora', { installation: told('d') });
    await c.changed();
    await time.pass(10 * MINUTE);
    expect(service.asked('/proof') - asked).toBeLessThan(5);
    room.says = 200;
    await time.pass(HOUR);
    expect(room.brought.at(-1)!.routes).toHaveLength(2);
  });

  it('leaves a Connect alone that knows nothing of proofs', async () => {
    const { time, room, c } = await subscriber();
    room.says = 404;
    const brought = room.brought.length;
    room.pair('dora', { installation: told('d') });
    await c.changed();
    await time.pass(10 * HOUR, 5 * MINUTE);
    expect(room.brought).toHaveLength(brought + 1);
  });
});

describe('when it asks', () => {
  it('asks once a day, and not once in between', async () => {
    const { time, service } = await subscriber({ phones: ['anna'] });
    const requests = service.requests.length;
    await time.pass(19 * HOUR, 5 * MINUTE);
    expect(service.requests).toHaveLength(requests);
    await time.pass(2 * HOUR, 5 * MINUTE);
    expect(service.requests).toHaveLength(requests + 1);
  });

  it('asks half an hour before the end of a short proof, and not again for the same end', async () => {
    const { time, service, room, c } = await subscriber();
    service.ends = Date.now() + 3 * HOUR;
    room.pair('dora', { installation: told('d') });
    await c.changed();
    const asked = service.asked('/proof');
    await time.pass(2.4 * HOUR);
    expect(service.asked('/proof')).toBe(asked);
    await time.pass(10 * MINUTE);
    expect(service.asked('/proof')).toBe(asked + 1);
    await time.pass(20 * MINUTE);
    expect(service.asked('/proof')).toBe(asked + 1);
    // Once more when it is over. An end that stays in the past brings no loop.
    await time.pass(10 * HOUR, 5 * MINUTE);
    expect(service.asked('/proof')).toBe(asked + 2);
  });

  it('pauses longer and longer without an answer, and keeps what Connect has', async () => {
    const { time, service, room, now } = await subscriber({ phones: ['anna'] });
    const { until } = await now();
    service.reply = () => ({ status: 503, body: { error: 'unavailable' } });
    await time.pass(20 * HOUR + MINUTE, 5 * MINUTE);
    const asked = service.asked('/proof');
    await time.pass(5 * HOUR);
    expect(service.asked('/proof') - asked).toBeLessThan(9);
    // Nobody hears that it is over because nobody answers.
    expect(await now()).toMatchObject({ state: 'active', until, silent: true, place: true });
    service.reply = undefined;
    await time.pass(HOUR + MINUTE);
    expect((await now()).silent).toBe(false);
    expect((await now()).until).toBeGreaterThan(until!);
    expect(room.brought.at(-1)!.routes).toHaveLength(1);
  });

  it('goes by how long a proof lasts when this computer’s clock is wrong', async () => {
    const time = madeUpTime();
    const service = soldService();
    service.ahead = 40 * DAY;
    service.subs.set(alice.user, [yearly()]);
    const c = await soldComputer(service);
    await c.open();
    await c.ok('account.devices.add', {});
    const asked = service.asked('/proof');
    await time.pass(19 * HOUR, 5 * MINUTE);
    expect(service.asked('/proof')).toBe(asked);
    await time.pass(2 * HOUR, 5 * MINUTE);
    expect(service.asked('/proof')).toBe(asked + 1);
  });

  it.each([[['/proof', '/subscription']], [['/subscription', '/proof']]])(
    'goes on by itself after a restart and a night of sleep, answered in the order %j',
    async (order) => {
      const { time, service, c } = await subscriber({ phones: ['anna'] });
      await c.stop();
      const requests = service.requests.length;
      const asked = service.asked('/proof');
      await time.pass(30 * HOUR, HOUR);
      expect(service.requests).toHaveLength(requests);
      // Both are under way at once, and answered in this order.
      const held = new Map<string, () => void>();
      service.reply = async (path, _, real) => {
        if (order.includes(path)) await new Promise<void>((go) => void held.set(path, go));
        return real();
      };
      const again = await soldComputer(service, {
        room: c.room,
        vault: c.vault,
        dataDir: c.dataDir,
        who: null,
      });
      await again.start();
      expect([...held.keys()].toSorted()).toEqual(order.toSorted());
      service.reply = undefined;
      for (const path of order) {
        held.get(path)!();
        await settled();
      }
      expect(service.asked('/proof')).toBe(asked + 1);
      expect(service.bodies('/proof').at(-1)).toMatchObject({ add: '', replace: '' });
      expect(c.room.brought.at(-1)!.routes).toHaveLength(1);
    },
  );

  it('asks once an hour while phones wait and nobody pays, and not at all without a phone that waits', async () => {
    const time = madeUpTime();
    const service = soldService();
    const c = await soldComputer(service);
    await c.open();
    const requests = service.requests.length;
    await time.pass(5 * HOUR, 5 * MINUTE);
    expect(service.requests).toHaveLength(requests);
    c.room.needs = true;
    await c.changed('connect.changed');
    const asked = service.asked('/proof');
    await time.pass(5 * HOUR, 5 * MINUTE);
    expect(service.asked('/proof') - asked).toBeLessThanOrEqual(5);
    expect(service.asked('/proof') - asked).toBeGreaterThan(3);
  });
});

describe('a proof that Connect has not got', () => {
  const again = (service: ReturnType<typeof soldService>, c: Awaited<ReturnType<typeof soldComputer>>) =>
    soldComputer(service, { room: c.room, vault: c.vault, dataDir: c.dataDir, who: null });

  it('is made anew and brought at once after a restart, and nobody is added for it', async () => {
    const { time, service, room, c } = await subscriber();
    room.says = 0;
    room.pair('dora', { installation: told('d') });
    await c.changed();
    expect(ids(service)).toContain(own('d'));
    await c.stop();
    const asked = service.asked('/proof');
    const brought = room.brought.length;
    room.says = 200;
    const next = await again(service, c);
    await next.start();
    expect(service.bodies('/proof').slice(asked)).not.toEqual([]);
    expect(
      service
        .bodies('/proof')
        .slice(asked)
        .every(({ add }) => add === ''),
    ).toBe(true);
    expect(room.brought.length).toBeGreaterThan(brought);
    expect(room.brought.at(-1)!.routes).toEqual(['route-dora-0']);
    // Delivered, so it is over: also after another restart.
    const delivered = service.asked('/proof');
    await time.pass(5 * HOUR, 5 * MINUTE);
    await next.stop();
    await (await again(service, next)).start();
    expect(service.asked('/proof')).toBe(delivered);
  });

  it('is made anew when Connect was turned off and on, also without a phone', async () => {
    const { service, room, c } = await subscriber();
    const asked = service.asked('/proof');
    room.object = null;
    await c.changed('connect.changed');
    expect(service.asked('/proof')).toBe(asked);
    room.object = 'b'.repeat(64);
    await c.changed('connect.changed');
    await c.changed('connect.changed');
    expect(service.bodies('/proof').slice(asked)).toMatchObject([{ room: roomOf(room.object), add: '' }]);
    expect(claimsOf(room.brought.at(-1)!.token).sub).toBe(roomOf(room.object));
  });

  it('never goes to another room than its own', async () => {
    const { time, room, c } = await subscriber({ phones: ['anna'] });
    room.says = 503;
    room.phones = [];
    await c.changed();
    const brought = room.brought.length;
    room.says = 200;
    room.object = 'b'.repeat(64);
    await c.changed('connect.changed');
    await time.pass(HOUR);
    expect(room.brought.slice(brought).map(({ token }) => claimsOf(token).sub)).toEqual([
      roomOf(room.object),
    ]);
  });

  it('is not asked for in a loop where Connect wants none, after a restart either', async () => {
    const { time, service, room, c } = await subscriber();
    room.says = 404;
    room.pair('dora', { installation: told('d') });
    await c.changed();
    await c.stop();
    await (await again(service, c)).start();
    const asked = service.asked('/proof');
    await time.pass(5 * HOUR, 5 * MINUTE);
    expect(service.asked('/proof')).toBe(asked);
  });
});

describe('a place that somebody else took meanwhile', () => {
  const others = (...letters: string[]) =>
    letters.map((letter) => ({ id: own(letter), system: 'macos', added: 1, seen: 1 }));
  /** It has seen two devices. Since then there are three. */
  async function late() {
    madeUpTime();
    const service = soldService();
    service.subs.set(alice.user, [yearly()]);
    service.places.set(alice.user, others('x', 'y'));
    const c = await soldComputer(service);
    await c.open();
    service.places.set(alice.user, others('x', 'y', 'z'));
    return { service, c };
  }

  it('brings the list as it is now, so that somebody can say which one goes', async () => {
    const { service, c } = await late();
    const asked = service.asked('/proof');
    const now = await c.ok<AccountSubscription>('account.devices.add', {});
    expect(now).toMatchObject({ place: false, devices: [{}, {}, { id: own('z') }] });
    expect(
      service
        .bodies('/proof')
        .slice(asked)
        .map(({ add }) => !!add),
    ).toEqual([true, false]);
    expect(await c.ok('account.devices.add', { replace: own('z') })).toMatchObject({ place: true });
  });

  it('fails if the list can’t be read then', async () => {
    const { service, c } = await late();
    for (const said of ['lost', { status: 503, body: { error: 'unavailable' } }] as const) {
      service.reply = (_, body, real) => (body.add ? real() : said);
      await expect(c.ok('account.devices.add', {})).rejects.toThrow('didn’t work');
    }
  });

  it('brings that list too where nobody waits for the answer', async () => {
    const { service, c } = await late();
    await c.ok('account.subscribe');
    expect(await c.ok('account.subscription')).toMatchObject({ place: false, devices: [{}, {}, {}] });
    expect(service.bodies('/proof').filter(({ add }) => add)).toHaveLength(1);
  });
});

describe('another account', () => {
  it('brings no phone back that somebody removed before', async () => {
    const { time, service, room, c } = await subscriber({ phones: ['anna'] });
    await c.ok('account.devices.remove', { id: own('a') });
    const as = async (who: typeof alice, before: Pick<typeof c, 'stop'>) => {
      await before.stop();
      await signedIn(c.dataDir, c.vault, who);
      const next = await soldComputer(service, { room, vault: c.vault, dataDir: c.dataDir, who: null });
      await next.open();
      return next;
    };
    const second = await as(bob, c);
    // Paired while somebody else was signed in.
    room.pair('dora', { installation: told('d') });
    await second.changed();
    const third = await as(alice, second);
    await time.pass(MINUTE);
    expect(ids(service)).toHaveLength(1);
    expect((await third.ok<AccountSubscription>('account.subscription')).waiting).toHaveLength(2);
    expect(room.brought.at(-1)!.routes).toEqual([]);
    // One that is paired now is new, and a click counts as always.
    room.pair('emil', { installation: told('e') });
    await third.changed();
    expect(ids(service).slice(1)).toEqual([own('e')]);
    await third.ok('account.devices.add', { deviceId: 'anna' });
    expect(ids(service).slice(1)).toEqual([own('e'), own('a')]);
  });

  it('starts with nothing of the one before', async () => {
    const { service, room, c } = await subscriber({ phones: ['anna'] });
    await c.stop();
    service.subs.set(bob.user, [yearly()]);
    await signedIn(c.dataDir, c.vault, bob);
    const next = await soldComputer(service, { room, vault: c.vault, dataDir: c.dataDir, who: null });
    await next.open();
    expect(await next.ok('account.subscription')).toMatchObject({
      state: 'active',
      place: false,
      devices: [],
    });
    await next.ok('account.devices.add', {});
    expect(ids(service, bob.user)).toHaveLength(2);
    expect(ids(service, bob.user).some((id) => ids(service).includes(id))).toBe(false);
  });
});
