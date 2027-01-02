import path from 'node:path';
import { z } from 'zod';
import { fail } from '../../core/errors.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import type { ConnectPhone, ConnectRoom } from '../remote/index.ts';
import type { AccountApi } from './api.ts';
import { deviceOf, type Installation, markOf, roomOf, standIn } from './device.ts';
import type { SignedIn } from './questions.ts';
import { type Device, deviceRecord, type No, type Proof, readProof } from './subscriptionApi.ts';

const FILE = 'subscription.json';
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** A proof lasts days. It is replaced after one, at a time of this computer's own. */
const EVERY = 20 * HOUR;
const SPREAD = 4 * HOUR;
/** One that ends sooner is replaced so long before its end. */
const BEFORE_END = 30 * MINUTE;
/** And never sooner than this after the last one. */
const LEAST = 10 * MINUTE;
/** After the first failure in a row, the second, and so on. Then always the last. */
const PAUSES = [MINUTE, 5 * MINUTE, 15 * MINUTE, HOUR];
/** A phone that was just paired says what it is called within moments. */
const INTRODUCTION = 5 * SECOND;
/** The service takes no more at once. */
const MOST_PHONES = 10;
/** A timer stands still while the computer sleeps, and knows nothing of a clock that was set. So look again this often. */
const LOOK = 5 * MINUTE;

/** All that is known about the places of one account. Nothing secret: a device is only a name that means nothing. */
const record = z.object({
  /** Whose. */
  mark: z.string(),
  /** The last answer, by this computer's clock. 0: none yet. */
  at: z.number().nonnegative(),
  /** When to ask again. Null: not by itself. */
  due: z.number().nullable(),
  /** False only if the service said for sure that nothing is paid. */
  paid: z.boolean().nullable(),
  devices: z.array(deviceRecord),
  /** The end of the proof that Connect has. */
  until: z.number().nullable(),
  /** The room whose Connect took the proof of this list. Null: none yet, so it is still owed. */
  brought: z.string().nullable(),
  /** The phones as they were in the last answer, each with its route and whether it has a place. */
  phones: z.array(z.string()),
  /** The routes that had their one chance to get a place by themselves, when they were paired. */
  known: z.array(z.string()),
  /** Somebody wants Connect here. As soon as there is a subscription, this computer and then its phones get the free places. */
  want: z.boolean(),
});
type Saved = z.infer<typeof record>;

interface Named extends ConnectPhone {
  ref: string;
  /** What it was called before it said its own name. Undefined: it has not said it. */
  before?: string;
}
interface Here {
  kept: SignedIn & { user: string };
  room: string;
  self: string;
  /** Each device once, the last used first. */
  phones: Named[];
}

interface Host {
  api: AccountApi;
  room: ConnectRoom;
  installation: Installation;
  /** Null: a development build, which keeps nothing. */
  dataDir: string | null;
  now(): number;
  random(): number;
  stop: AbortSignal;
  kept(): SignedIn | null;
  selling(): boolean;
  notSelling(): Promise<void>;
  refused(kept: SignedIn): Promise<void>;
  changed(): void;
  /** Whether something is paid is another than it was. */
  turned(): void;
}

/** Growing pauses. A clock that went back ends one. */
class Pause {
  fails = 0;
  #from = 0;
  readonly #now: () => number;
  constructor(now: () => number) {
    this.#now = now;
  }
  failed(): void {
    this.fails++;
    this.#from = this.#now();
  }
  over(): void {
    this.fails = 0;
  }
  /** How long still. */
  get left(): number {
    if (!this.fails) return 0;
    const since = this.#now() - this.#from;
    const whole = PAUSES[Math.min(this.fails, PAUSES.length) - 1]!;
    return since < 0 ? 0 : Math.max(0, whole - since);
  }
}

/**
 * The places of this computer and its phones, and the proof of them that Connect gets. One thing at a time. Each round does
 * what is most urgent, until nothing is.
 *
 * Connect keeps what it has until that ends, so nobody is cut off because a service is silent. For each change of the phones
 * there is a new proof, and what belongs to one proof never changes. Only a person adds a device: somebody subscribes or
 * wants Connect here, pairs a phone, or says which device goes. A phone that tells its own name takes the place that it
 * already has under the other one, and no other.
 */
export class Places {
  readonly #host: Host;
  readonly #file: string | null;
  #saved: Saved | null = null;
  #loading?: Promise<void>;
  #turns: Promise<unknown> = Promise.resolve();
  #waiting = false;
  #timer?: NodeJS.Timeout;
  /** Signed, and not with Connect yet. It goes to its room as it is, as often as that takes. */
  #proof: (Proof & { room: string; routes: string[] }) | null = null;
  /** The room whose Connect wanted none. In this run it is not made anew for that. */
  #declined: string | null = null;
  readonly #asking: Pause;
  readonly #bringing: Pause;
  /** Connect does not want the phones of one proof after another. */
  readonly #unwanted: Pause;
  /** The answer to an addition was lost, or there was no place. The list says what is so, and it is not sent again. */
  #unsure = false;
  #heard = 0;
  /** Whose these are. */
  #session = '';

  constructor(host: Host) {
    this.#host = host;
    this.#file = host.dataDir && path.join(host.dataDir, FILE);
    this.#asking = new Pause(host.now);
    this.#bringing = new Pause(host.now);
    this.#unwanted = new Pause(host.now);
  }

  /* ---------------- what is known ---------------- */

  /** Whether this computer has used a subscription, so that it goes on without anybody looking. */
  async used(): Promise<boolean> {
    await this.#load();
    return !!this.#saved && (this.#saved.want || this.#saved.paid !== false);
  }

  #load(): Promise<void> {
    this.#loading ??= (async () => {
      if (!this.#file) return;
      const saved = await readJson<unknown>(this.#file, null).catch(() => null);
      // It can be made again, so a damaged one only costs a question.
      this.#saved ??= record.safeParse(saved).data ?? null;
    })();
    return this.#loading;
  }

  #of(kept: { user: string }): Saved {
    const mark = markOf(kept.user);
    if (this.#saved?.mark === mark) return this.#saved;
    return {
      mark,
      at: 0,
      due: null,
      paid: null,
      devices: [],
      until: null,
      brought: null,
      phones: [],
      known: [],
      want: false,
    };
  }

  async #keep(kept: { user: string }, change: Partial<Saved>): Promise<void> {
    const before = this.#of(kept);
    const next = { ...before, ...change };
    // Another account. The phones that are here already are not new for it: somebody may have removed one of them.
    if (this.#saved !== before) {
      const here = await this.#host.room.read();
      const routes = [this.#saved?.known, next.known, here?.phones.map(({ route }) => route)];
      next.known = [...new Set(routes.flatMap((some) => some ?? []))].slice(-50);
    }
    // Somebody removed one of the phones while the free places were still being given. None of them gets one by itself now.
    if (before.want && change.devices && this.#removed(before, next)) {
      next.want = false;
      next.known = [...new Set([...next.known, ...next.phones.map((one) => one.split(' ')[0]!)])].slice(-50);
    }
    if (this.#saved === before && JSON.stringify(before) === JSON.stringify(next)) return;
    this.#saved = next;
    this.#host.changed();
    // What the disk refuses is asked for again after a restart.
    if (this.#file) await writeJson(this.#file, next).catch(() => {});
  }

  /** Whether a phone that is still here had a place and has none now. One that changed its name has kept it. */
  #removed(before: Saved, next: Saved): boolean {
    const placed = ({ phones, devices }: Saved, has: boolean) =>
      phones.flatMap((one) => {
        const [route, ref] = one.split(' ');
        return devices.some(({ id }) => id === ref) === has ? [route] : [];
      });
    const had = placed(before, true);
    return placed(next, false).some((route) => had.includes(route));
  }

  async #here(): Promise<Here | null> {
    await this.#load();
    const kept = this.#host.kept();
    if (!kept?.user) return null;
    const { user } = kept;
    const [room, value] = await Promise.all([
      this.#host.room.read(),
      this.#host.installation.value().catch(() => null),
    ]);
    if (!room || !value) return null;
    const phones = new Map<string, Named>();
    const used = (phone: ConnectPhone) => Date.parse(phone.lastSeenAt ?? phone.createdAt) || 0;
    for (const phone of room.phones.toSorted((a, b) => used(b) - used(a))) {
      const before = deviceOf(user, standIn(phone.peer));
      const own = phone.installation && deviceOf(user, phone.installation.value);
      const ref = own ?? before;
      // Paired twice is one device. The pairing that was used last is the one that works.
      if (!phones.has(ref)) phones.set(ref, { ...phone, ref, ...(own && { before }) });
    }
    if (this.#session !== kept.session) {
      this.#session = kept.session;
      this.#proof = null;
      this.#declined = null;
      this.#unsure = false;
      for (const pause of [this.#asking, this.#bringing, this.#unwanted]) pause.over();
    }
    return {
      kept: { ...kept, user },
      room: roomOf(room.object),
      self: deviceOf(user, value),
      phones: [...phones.values()].slice(0, MOST_PHONES),
    };
  }

  /** What the window shows. Null: nobody is signed in, or nobody knows yet. */
  async status() {
    await this.#load();
    const kept = this.#host.kept();
    if (!kept?.user) return null;
    const { devices, until, at, paid } = this.#of({ user: kept.user });
    const here = await this.#here();
    const has = (ref: string) => devices.some(({ id }) => id === ref);
    const value = await this.#host.installation.value().catch(() => null);
    const self = value && deviceOf(kept.user, value);
    return {
      devices,
      self,
      phones: here?.phones ?? [],
      // Only these answers say it. Before the first one nobody knows.
      place: self && at && paid !== false ? has(self) : null,
      waiting: at && paid !== false ? (here?.phones ?? []).filter(({ ref }) => !has(ref)) : [],
      until: until !== null && until > this.#host.now() ? until : null,
      silent: this.#asking.fails > 0,
    };
  }

  /* ---------------- what others say ---------------- */

  #inTurn<T>(run: () => Promise<T>): Promise<T> {
    const turn = this.#turns.then(run);
    this.#turns = turn.catch(() => {});
    return turn;
  }

  /** Something may have changed. Many of these are one round. */
  poke = (): void => {
    if (this.#waiting || this.#host.stop.aborted) return;
    this.#waiting = true;
    void this.#inTurn(async () => {
      this.#waiting = false;
      await this.#rounds();
    }).catch(() => {});
  };

  /** How many answers have come. Whoever asks elsewhere notes it first, and passes it to `learn`. */
  get heard(): number {
    return this.#heard;
  }

  /**
   * What the service said elsewhere about the subscription, and who has a place. An answer that came here meanwhile may be
   * newer, so then the list is read again instead, unless both say the same.
   */
  learn(kept: SignedIn, paid: boolean | null, devices: Device[], heard: number): Promise<void> {
    return this.#inTurn(async () => {
      const { user } = kept;
      if (!user || this.#host.kept() !== kept) return;
      await this.#load();
      const before = this.#of({ user });
      const late = heard !== this.#heard;
      if (late && paid === false) return;
      if (paid !== null) this.#asking.over();
      const ids = (all: Device[]) => all.map(({ id }) => id).join();
      const unclear = late && ids(devices) !== ids(before.devices);
      // From here on it asks by itself again.
      const due = unclear || (paid && before.paid !== true) ? this.#host.now() : before.due;
      await this.#keep({ user }, { ...(!late && { devices }), due, ...(paid !== null && { paid }) });
      await this.#rounds();
    });
  }

  /** Somebody subscribes here, or wants to use the subscription here. */
  want(kept: SignedIn, want: boolean): Promise<void> {
    return this.#inTurn(async () => {
      const { user } = kept;
      if (!user || this.#host.kept() !== kept) return;
      await this.#load();
      await this.#keep({ user }, { want });
      await this.#rounds();
    });
  }

  /** Somebody adds this computer or one of its phones, and says what goes for it. */
  add(deviceId: string | undefined, replace: string | undefined): Promise<void> {
    return this.#inTurn(async () => {
      const here = await this.#here();
      if (!here) return fail('conflict', 'Turn Connect on first.');
      const ref = deviceId
        ? here.phones.find((phone) => phone.deviceId === deviceId)?.ref
        : deviceId === undefined
          ? here.self
          : undefined;
      if (!ref) return fail('not_found', 'This phone is no longer paired.');
      this.#asking.over();
      const said = await this.#ask(here, { add: ref, replace });
      // The list says what became of it, or who has the places. It is never sent again by itself: somebody may have removed
      // the device since.
      const read = said === 'lost' || said === 'places' ? await this.#ask(here, {}) : said;
      const added = this.#of(here.kept).devices.some(({ id }) => id === ref);
      if (said === 'later' || (!added && (said === 'lost' || read === 'later' || read === 'lost')))
        return fail('conflict', 'That didn’t work. Check your internet connection and try again.');
      // Its phones come after it, while there is room.
      if (added && ref === here.self) await this.#keep(here.kept, { want: true });
      await this.#rounds();
    });
  }

  /** Somebody presses Retry. */
  again(): Promise<void> {
    return this.#inTurn(async () => {
      const failed = this.#asking.fails > 0;
      this.#asking.over();
      this.#bringing.over();
      const here = failed && (await this.#here());
      if (here) await this.#keep(here.kept, { due: this.#host.now() });
      await this.#rounds();
    });
  }

  /* ---------------- the rounds ---------------- */

  async #rounds(): Promise<void> {
    clearTimeout(this.#timer);
    let wait: number | undefined;
    // More than there are devices. Whatever goes wrong, it stops.
    for (let round = 0; round < 12; round++) {
      const next = await this.#next();
      wait = typeof next === 'number' ? next : undefined;
      if (typeof next !== 'function') break;
      await next();
    }
    if (wait === undefined || this.#host.stop.aborted) return;
    this.#timer = setTimeout(this.poke, Math.min(LOOK, Math.max(SECOND, wait))).unref();
  }

  /** What to do now, or how long until there can be something. Undefined: until somebody says so. */
  async #next(): Promise<(() => Promise<unknown>) | number | undefined> {
    const { now, selling, room, stop } = this.#host;
    if (stop.aborted || !selling()) return undefined;
    const here = await this.#here();
    if (!here) return undefined;
    if (this.#proof && this.#proof.room !== here.room) this.#proof = null;
    const s = this.#of(here.kept);
    const has = (ref: string) => s.devices.some(({ id }) => id === ref);
    const pause = this.#asking.left;
    const waits: number[] = [];

    if (!pause) {
      if (this.#unsure) return () => this.#ask(here, {});
      if (s.paid !== false) {
        // The list may be old by now. The service does this only while the other name still has its place.
        const told = here.phones.find(({ before }) => before && has(before));
        if (told) return () => this.#ask(here, { add: told.ref, replace: told.before });
      }
      if (s.want && s.paid) {
        const ref = [here.self, ...here.phones.map((phone) => phone.ref)].find((one) => !has(one));
        const done = () => this.#keep(here.kept, { want: false, known: here.phones.map((p) => p.route) });
        if (!ref) return done;
        return async () => {
          const said = await this.#ask(here, { add: ref });
          // Nobody is asked here, so what has no room waits until somebody says what goes for it.
          if (said === 'places' || said === 'lost') await done();
        };
      }
      const added = has(here.self) && here.phones.find(({ route }) => !s.known.includes(route));
      if (added && s.paid) {
        const age = now() - Date.parse(added.createdAt);
        if (!added.installation && !has(added.ref) && age >= 0 && age < INTRODUCTION)
          return INTRODUCTION - age;
        return async () => {
          await this.#keep(here.kept, { known: [...s.known, added.route].slice(-50) });
          await this.#ask(here, has(added.ref) ? {} : { add: added.ref });
        };
      }
      const changed = has(here.self) && this.#phones(here, s.devices).join() !== s.phones.join();
      // The last one never got there, or Connect was turned off and on since.
      const owed = has(here.self) && !this.#proof && s.brought !== here.room && this.#declined !== here.room;
      if (s.paid && (changed || owed)) return () => this.#ask(here, {});
      const since = now() - s.at;
      if (s.due !== null && s.paid && (now() >= s.due || since < 0)) return () => this.#ask(here, {});
      // Connect has no proof, and nobody here knows why: perhaps somebody has subscribed on a phone.
      if (room.needed() && !this.#proof && (!s.at || s.paid === false || has(here.self))) {
        if (!s.at || since >= HOUR || since < 0) return () => this.#ask(here, {});
        waits.push(HOUR - since);
      }
      if (s.due !== null && s.paid) waits.push(s.due - now());
    } else waits.push(pause);

    if (this.#proof) {
      if (!this.#bringing.left) return () => this.#bring(here);
      waits.push(this.#bringing.left);
    }
    return waits.length ? Math.min(...waits) : undefined;
  }

  #phones = (here: Here, devices: Device[]): string[] =>
    here.phones.map(({ route, ref }) => `${route} ${ref} ${devices.some(({ id }) => id === ref)}`).sort();

  /** Without `add` it is a report, which gives nobody a place. */
  async #ask(here: Here, change: { add?: string; replace?: string }): Promise<'ok' | 'old' | No> {
    const { api, now, random, stop, kept } = this.#host;
    const { self, phones, room } = here;
    const body = {
      room,
      self,
      // An app that is too old to say what it is runs on an iPhone. There was no other one.
      phones: phones.map(({ ref, installation }) => `${ref}.${installation?.system ?? 'ios'}`).join(),
      add: change.add ?? '',
      replace: change.replace ?? '',
    };
    const who = kept();
    if (!who || who.session !== here.kept.session) return 'old';
    const answer = readProof(await api.proof(who.session, body, stop));
    this.#heard++;
    if (stop.aborted || kept() !== who) return 'old';
    if (typeof answer === 'string') {
      await this.#refused(here, who, answer, !!change.add);
      return answer;
    }
    this.#unsure = false;
    this.#asking.over();
    const { proof, devices } = answer;
    if (this.#of(here.kept).paid === false) this.#host.turned();
    const at = now();
    const listed = this.#phones(here, devices);
    const known = this.#of(here.kept).known.filter((route) => phones.some((p) => p.route === route));
    if (!proof) {
      this.#proof = null;
      await this.#keep(here.kept, { at, due: null, paid: true, devices, phones: listed, known });
      return 'ok';
    }
    const routes = phones.filter(({ ref }) => devices.some(({ id }) => id === ref)).map((p) => p.route);
    this.#proof = { ...proof, room, routes: routes.slice(0, proof.phones) };
    this.#bringing.over();
    // By how long it lasts, not by the day it ends, because this computer's clock can be wrong. The same end can come again.
    // So within its last half hour the next question waits until it is over, and for one that is over until the next day.
    const { lasts } = proof;
    const day = EVERY + random() * SPREAD;
    const soon = lasts > BEFORE_END ? lasts - BEFORE_END : lasts > 0 ? lasts + MINUTE : day;
    const due = at + Math.min(day, Math.max(LEAST, soon));
    await this.#keep(here.kept, { at, due, paid: true, devices, brought: null, phones: listed, known });
    return 'ok';
  }

  async #refused(here: Here, who: SignedIn, no: No, adds: boolean): Promise<void> {
    if (no === 'session') return this.#host.refused(who);
    if (no === 'route') return this.#host.notSelling();
    if (no === 'unpaid') {
      this.#unsure = false;
      this.#asking.over();
      this.#proof = null;
      if (this.#of(here.kept).paid) this.#host.turned();
      return this.#keep(here.kept, { at: this.#host.now(), due: null, paid: false });
    }
    if (no === 'places') {
      this.#unsure = true;
      return this.#asking.over();
    }
    // The list is read at once. Only if that has no answer either is it time to wait.
    if (no === 'lost' && adds) this.#unsure = true;
    else this.#asking.failed();
    this.#host.changed();
  }

  async #bring(here: Here): Promise<void> {
    const proof = this.#proof!;
    const status = await this.#host.room.entitle(proof.token, proof.routes);
    if (this.#host.stop.aborted) return;
    if (status === 200) {
      this.#proof = null;
      this.#bringing.over();
      this.#unwanted.over();
      return this.#keep(here.kept, { until: proof.until, brought: proof.room });
    }
    if (status === 400) {
      // Not these phones. A new proof names them as they are now.
      this.#proof = null;
      this.#declined = proof.room;
      this.#unwanted.failed();
      return this.#keep(here.kept, { due: this.#host.now() + this.#unwanted.left });
    }
    // It wants none of this. If it does one day, it says so.
    if (status === 401 || status === 403 || status === 404) {
      this.#proof = null;
      this.#declined = proof.room;
    } else this.#bringing.failed();
  }

  /** Nothing starts any more, and what is under way has ended. */
  async close(): Promise<void> {
    clearTimeout(this.#timer);
    await this.#turns;
  }
}
