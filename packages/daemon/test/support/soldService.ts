import path from 'node:path';
import { onTestFinished, vi } from 'vitest';
import { writeJson } from '../../src/core/jsonFile.ts';
import { registerAccount } from '../../src/modules/account/index.ts';
import type { ConnectPhone, ConnectRoom } from '../../src/modules/remote/index.ts';
import { fakeVault } from './accountVault.ts';
import { testContext } from './context.ts';
import { tempDir } from './tmp.ts';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const alice = { user: 'aaaaaaaaaaaaaaaaaaaaaa', email: 'a•••@example.test', way: 'github' };
export const bob = { user: 'bbbbbbbbbbbbbbbbbbbbbb', email: 'b•••@example.test', way: 'google' };
const ORIGIN = 'https://account.example.test';
const session = (who: { user: string }) => who.user[0]!.repeat(80);

type Body = Record<string, string>;
export type Said = { status: number; body?: unknown } | 'lost';
interface Place {
  id: string;
  system: string;
  added: number;
  seen: number;
}
type Sub = Record<'id' | 'store' | 'plan' | 'state', string> & { until: number | null; renews: boolean };
export const yearly = (over: Partial<Sub> = {}): Sub => ({
  id: 'sub_1',
  store: 'web',
  plan: 'yearly',
  state: 'active',
  until: Date.now() + 300 * DAY,
  renews: true,
  ...over,
});

/**
 * The account service's part of a subscription, in this process and on the clock of the test. Never a deployed service.
 * Its rules about places are those of the service: only `add` gives one, and a swap needs the one that it replaces.
 */
export function soldService() {
  const service = {
    selling: true,
    /** What each account has. */
    subs: new Map<string, Sub[]>(),
    places: new Map<string, Place[]>(),
    /** So long a proof lasts. */
    lasts: 72 * HOUR,
    /** The end of what is paid, if no proof may last longer. */
    ends: undefined as number | undefined,
    /** The service's clock, which a wrong one here knows nothing of. */
    ahead: 0,
    requests: [] as { path: string; body: Body; who: string }[],
    /** Change, hold or lose an answer after the work was done. */
    reply: undefined as ((path: string, body: Body, real: () => Said) => Said | Promise<Said>) | undefined,
    last: new Map<string, number>(),
    asked: (path: string) => service.requests.filter((one) => one.path === path).length,
    bodies: (path: string) => service.requests.filter((one) => one.path === path).map(({ body }) => body),
    fetch: (async (url, init) => {
      const path = String(url).replace(ORIGIN, '');
      const body: Body = init?.body ? JSON.parse(String(init.body)) : {};
      const bearer = new Headers(init?.headers).get('authorization')?.slice('Bearer '.length);
      const who = [alice, bob].find((one) => session(one) === bearer);
      service.requests.push({ path: path.replace('/api', ''), body, who: who?.user ?? '' });
      const real = () => work(path, body, who);
      const said = service.reply ? await service.reply(path.replace('/api', ''), body, real) : real();
      init?.signal?.throwIfAborted();
      if (said === 'lost') throw new TypeError('fetch failed');
      return Response.json(said.body ?? {}, { status: said.status });
    }) as typeof fetch,
  };
  const no = (status: number, error: string): Said => ({ status, body: { error } });
  const clock = () => Date.now() + service.ahead;
  const pays = (user: string) =>
    (service.subs.get(user) ?? []).some(({ state }) => !['failed', 'pending'].includes(state));
  const shown = (user: string) => service.places.get(user) ?? [];

  function work(path: string, body: Body, who: typeof alice | undefined): Said {
    if (path === '/accounts.json')
      return {
        status: 200,
        body: {
          v: 1,
          open: { 'cadre-desktop': ['github'] },
          ...(service.selling ? { selling: true } : {}),
        },
      };
    if (!who) return no(401, 'session');
    if (path === '/api/session/end') return { status: 200, body: {} };
    if (path === '/api/account') return { status: 200, body: who };
    if (!service.selling) return no(404, 'route');
    const { user } = who;
    if (path === '/api/subscription') {
      const subs = service.subs.get(user) ?? [];
      const state = subs[0]?.state ?? 'none';
      return {
        status: 200,
        body: { state, subs, missing: [], paying: null, buy: true, trial: true, devices: shown(user) },
      };
    }
    if (path === '/api/devices/remove') {
      service.places.set(
        user,
        shown(user).filter(({ id }) => id !== body.id),
      );
      return { status: 200, body: { devices: shown(user) } };
    }
    if (path !== '/api/proof') return no(404, 'route');
    if (Object.keys(body).sort().join() !== 'add,phones,replace,room,self') return no(400, 'request');
    const { self, add, replace } = body as Record<'self' | 'add' | 'replace', string>;
    const named = body.phones ? body.phones.split(',').map((one) => one.split('.') as [string, string]) : [];
    const all: [string, string][] = [[self, 'macos'], ...named];
    if (new Set(all.map(([id]) => id)).size < all.length || (add && !all.some(([id]) => id === add)))
      return no(400, 'request');
    if (!pays(user)) return no(409, 'unpaid');
    const before = shown(user);
    const stay = before.filter(({ id }) => id !== replace || id === add);
    const late = !!replace && replace !== add && !before.some(({ id }) => id === replace);
    const day = Math.floor(clock() / DAY);
    if (add && !late && !stay.some(({ id }) => id === add)) {
      if (stay.length >= 3) return no(409, 'places');
      stay.push({ id: add, system: all.find(([id]) => id === add)![1], added: day, seen: day });
    }
    service.places.set(user, stay);
    const has = (id: string) => stay.some((one) => one.id === id);
    const waiting = all.map(([id]) => id).filter((id) => !has(id));
    if (!has(self)) return { status: 200, body: { token: null, until: null, devices: stay, waiting } };
    const n = Math.max((service.last.get(user) ?? 0) + 1, clock());
    service.last.set(user, n);
    const until = Math.min(service.ends ?? Infinity, clock() + service.lasts);
    const phones = named.filter(([id]) => has(id)).length;
    const claims = {
      sub: body.room,
      iat: Math.floor(clock() / 1000),
      exp: Math.floor(until / 1000),
      phones,
      n,
    };
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const token = `${part({ alg: 'EdDSA' })}.${part(claims)}.c2lnbmVk`;
    return { status: 200, body: { token, until, devices: stay, waiting } };
  }
  return service;
}
export type SoldService = ReturnType<typeof soldService>;

/** What a proof says. Nobody here signs one, so nobody here can check it either. */
export const claimsOf = (token: string): { sub: string; phones: number; n: number } =>
  JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString());

/** Connect on this computer, as the account sees it. */
export function fakeRoom() {
  const room = {
    object: '3f0c9a5d7e21b8460fd2c6a94be7135088d1f27ac05e6b93417da8fc62e0b59d' as string | null,
    phones: [] as ConnectPhone[],
    needs: false,
    brought: [] as { token: string; routes: string[] }[],
    /** What Connect says to a proof. */
    says: 200,
    async read() {
      return room.object ? { object: room.object, phones: [...room.phones] } : null;
    },
    needed: () => room.needs,
    async entitle(token: string, routes: string[]) {
      room.brought.push({ token, routes: [...routes] });
      if (room.says === 200) room.needs = false;
      return room.says;
    },
    pair(name: string, over: Partial<ConnectPhone> = {}) {
      const phone: ConnectPhone = {
        route: `route-${name}-${room.phones.length}`,
        peer: `12D3KooW${name}`,
        deviceId: name,
        name,
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        ...over,
      };
      room.phones.push(phone);
      return phone;
    },
  };
  return room satisfies ConnectRoom;
}
export const told = (letter: string, system: 'ios' | 'android' = 'ios') => ({
  value: Buffer.alloc(32, letter).toString('base64url'),
  system,
});

/**
 * Everything under way has come to its end: no file is being read, written or closed, and nothing follows from the last one.
 * Node names the closing of a file on its own. On a busy computer that alone can take longer than all the turns here.
 */
export async function settled() {
  for (let quiet = 0; quiet < 40; quiet++) {
    await new Promise(setImmediate);
    if (process.getActiveResourcesInfo().some((one) => /^(FS|Close)Req/.test(one))) quiet = 0;
  }
}

/** A computer on a made-up clock. `who`: signed in already, by an earlier run of the app. */
export async function soldComputer(
  service: SoldService,
  {
    room = fakeRoom(),
    who = alice as typeof alice | null,
    dataDir = undefined as string | undefined,
    vault = fakeVault(),
  } = {},
) {
  // Something of it lies beside the data folder, so this one has a folder of its own around it.
  const t = await testContext({ dataDir: dataDir ?? path.join(await tempDir(), 'Cadre') });
  const { ctx, router, bus } = t;
  const deps = { vault, origin: ORIGIN, fetch: service.fetch, random: () => 0 };
  const dir = t.dataDir;
  if (who) await signedIn(dir, vault, who);
  const stop = registerAccount(router, ctx, deps, room);
  onTestFinished(stop);
  const ok = async <T>(method: string, params: object = {}): Promise<T> => {
    const answer = await t.call(method, params);
    if (!answer.ok) throw new Error(answer.error.message);
    await settled();
    return answer.result as T;
  };
  return {
    ...t,
    room,
    vault,
    stop,
    ok,
    /** The daemon is up. */
    async start() {
      for (const begin of ctx.onStart) await begin({} as never);
      await settled();
    },
    /** Something changed about Connect or its phones. */
    async changed(topic: 'connect.changed' | 'devices.changed' = 'devices.changed') {
      bus.emit(topic, (topic === 'connect.changed' ? { phones: room.phones.length } : []) as never);
      await settled();
    },
    /** Settings is opened. */
    async open() {
      await ok('account.refresh');
      await settled();
    },
  };
}

/** Another app on this computer signed in before, or this one in an earlier run. */
export async function signedIn(
  dataDir: string,
  vault: ReturnType<typeof fakeVault>,
  { user, ...who }: typeof alice,
  /** False: by a version that kept no account ID. */
  { id = true } = {},
) {
  const kept = { ...who, ...(id && { user }), session: session({ user }) };
  const sealed = await vault.seal(JSON.stringify(kept));
  await writeJson(`${dataDir}/account.json`, {
    sealed,
    asked: { good: Date.now(), tried: Date.now(), failures: 0 },
    list: null,
  });
}

/** Made-up time. Only the timers and the date: what is under way goes on as always. */
export function madeUpTime(now = Date.UTC(2027, 0, 2, 9)) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now });
  onTestFinished(() => void vi.useRealTimers());
  return {
    /** In steps, so that whatever a timer begins is over before the next one. */
    async pass(ms: number, step = MINUTE) {
      for (let left = ms; left > 0; left -= step) {
        await vi.advanceTimersByTimeAsync(Math.min(left, step));
        await settled();
      }
      await settled();
    },
  };
}
