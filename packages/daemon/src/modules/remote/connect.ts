import {
  type ConnectPlan,
  type ConnectStatus,
  connectObject,
  connectProtocol,
  isConnectCredential,
  type ParsedParams,
} from '@aieditor/shared';
import { z } from 'zod';
import { fail, RpcFailure } from '../../core/errors.ts';
import type { EventBus } from '../../core/events.ts';
import type { Logger } from '../../core/log.ts';
import {
  type ConnectDial,
  type ConnectLinkState,
  type ConnectSocket,
  type ConnectTransport,
  connectDial,
  startConnect,
} from '../../server/connect.ts';
import { ConnectPairing, type Phone } from './connectPairing.ts';
import { ConnectNeeds } from './connectPlan.ts';
import { ConnectRelay, relayStatus } from './connectRelay.ts';
import type { ConnectVault } from './connectVault.ts';
import type { Devices } from './devices.ts';
import { watchNetwork } from './network.ts';

/** What the process hosting the daemon supplies. Never from an RPC, the renderer or the environment. */
export interface ConnectDeps {
  vault: ConnectVault;
  fetch?: typeof fetch;
  /** A local relay, for tests. */
  origin?: string;
  dial?: ConnectDial;
  watch?: typeof watchNetwork;
  /** How often an open QR asks whether a phone scanned it. */
  pollMs?: number;
  /** How often a computer without a subscription asks again while a phone waits in the middle of pairing. */
  joinedRecheckMs?: number;
}

const MAX_PHONES = 5;
/** The relay still forwards the receipt of a phone that removed itself. */
const RECEIPT_MS = 250;
const RETRY_MS = 30_000;
const MAX_RETRY_MS = 30 * 60_000;
/** It may be bought on the phone that is being paired, and its code ends in minutes. The relay's own limit is the same. */
const JOINED_RECHECK_MS = 10_000;

const phone = z.object({
  route: z.uuidv4(),
  /** The phone's peer ID, verified with the QR's proof before it was saved. */
  peer: z.string(),
  /** This computer's peer ID and private key, made for this phone alone. */
  desktop: z.string(),
  key: z.string(),
  confirmed: z.boolean(),
});
const credential = z.string().refine(isConnectCredential);
const record = z.object({
  account: z.object({ session: credential, recovery: credential }).nullable(),
  phones: z.array(phone).max(MAX_PHONES + 1),
  /** Routes and accounts that ended here while the relay did not answer. */
  revoke: z.array(z.uuidv4()).max(64),
  remove: z.array(credential).max(8),
});
type Saved = z.infer<typeof record>;

/** A phone that is paired over the relay, as the subscription needs to know it. */
export interface RoomPhone {
  route: string;
  peer: string;
  deviceId: string;
}

interface Link {
  phone: Phone;
  transport: ConnectTransport;
  state: ConnectLinkState;
  socket?: ConnectSocket;
}

const blank = (): Saved => ({ account: null, phones: [], revoke: [], remove: [] });

/**
 * The managed relay's account on this computer, one link per phone and the open invitation. The only owner of the
 * sealed record. Local authority always ends first: a phone is unpaired here before the relay is told.
 */
export class ConnectService {
  readonly #vault: ConnectVault;
  readonly #relay: ConnectRelay;
  readonly #dial: ConnectDial;
  readonly #watch: typeof watchNetwork;
  readonly #devices: Devices;
  readonly #bus: EventBus;
  readonly #log: Logger;
  readonly #accept: (socket: ConnectSocket) => void;

  #saved = blank();
  #storage = true;
  #gone = false;
  readonly #needs: ConnectNeeds;
  #links = new Map<string, Link>();
  readonly pairing: ConnectPairing;
  #busy = false;
  #closed = false;
  #writes: Promise<void> = Promise.resolve();
  #flushing = false;
  #flushWait = RETRY_MS;
  #flushTimer?: NodeJS.Timeout;
  /** The last write failed, so the disk holds something older. */
  #unsaved = false;
  #unwatch?: () => void;

  constructor(
    deps: ConnectDeps,
    own: { devices: Devices; bus: EventBus; log: Logger; accept: (socket: ConnectSocket) => void },
  ) {
    this.#vault = deps.vault;
    this.#relay = new ConnectRelay(deps.fetch ?? fetch, deps.origin);
    this.#dial = deps.dial ?? connectDial(deps.origin);
    this.#watch = deps.watch ?? watchNetwork;
    this.#devices = own.devices;
    this.#bus = own.bus;
    this.#log = own.log;
    this.#accept = own.accept;
    this.#needs = new ConnectNeeds({
      relay: this.#relay,
      session: () => (this.#gone || this.#closed ? null : (this.#saved.account?.session ?? null)),
      waiting: () =>
        this.pairing.state === 'joined' ? (deps.joinedRecheckMs ?? JOINED_RECHECK_MS) : undefined,
      redial: () => this.#redial('offline'),
      lost: (session) => this.#lost(session),
      changed: () => this.#changed(),
    });
    this.pairing = new ConnectPairing(
      { relay: this.#relay, devices: own.devices, bus: own.bus, log: own.log, pollMs: deps.pollMs },
      {
        session: () => {
          if (this.#busy) return fail('conflict', 'Still working on the last change. Try again in a moment.');
          return this.#session();
        },
        room: () => {
          if (this.#paired().length >= MAX_PHONES)
            fail('conflict', `Up to ${MAX_PHONES} phones can be paired. Remove one first.`);
        },
        phones: () => this.#saved.phones,
        add: (p) => {
          this.#saved.phones = [...this.#saved.phones, p];
          return this.#save();
        },
        connect: (p) => this.#connect(p),
        forget: (p) => this.#forget(p),
        revoke: (route) => {
          this.#saved.revoke = [...this.#saved.revoke, route].slice(-64);
          void this.#flush();
        },
        flush: () => this.#flush(),
        lost: (session) => this.#lost(session),
        explain: (error, session) => this.#explain(error, session),
        changed: () => this.#changed(),
        closed: () => this.#closed,
      },
    );
  }

  /* ---------------- status ---------------- */

  status(): ConnectStatus {
    const paired = this.#paired();
    const links = paired.map((p) => this.#links.get(p.peer)?.state ?? 'offline');
    return {
      state: !this.#storage ? 'no-storage' : this.#gone ? 'gone' : this.#saved.account ? 'on' : 'off',
      link: !links.length
        ? 'idle'
        : links.includes('ready')
          ? 'ready'
          : links.includes('connecting')
            ? 'connecting'
            : 'offline',
      ...this.#needs.status,
      phones: paired.length,
      maxPhones: MAX_PHONES,
      ...(this.pairing.state ? { pairing: this.pairing.state } : {}),
    };
  }

  #paired(): Phone[] {
    return this.#saved.phones.filter((p) => this.#devices.pairedPeer(p.peer));
  }

  #changed(): void {
    if (!this.#closed) this.#bus.emit('connect.changed', { phones: this.#paired().length });
  }

  /* ---------------- the sealed record ---------------- */

  /** Nothing here reaches the relay unless the user turned Connect on before. */
  async load(): Promise<void> {
    try {
      const data = await this.#vault.read();
      if (this.#closed) return;
      this.#storage = true;
      const saved = data === null ? blank() : record.parse(JSON.parse(data));
      const { identityId, validPin } = await connectProtocol();
      for (const p of saved.phones)
        if (
          !validPin(p.peer) ||
          p.peer === p.desktop ||
          identityId(Buffer.from(p.key, 'base64')) !== p.desktop
        )
          throw new Error('Damaged record');
      this.#saved = saved;
    } catch {
      // Locked, replaced or damaged. Nothing connects, and nothing is thrown away either.
      this.#storage = false;
      this.#log.warn('the Connect account could not be opened');
      return;
    }
    if (this.#closed) return;
    // A pairing that no one confirmed, or a phone that was removed just before a crash.
    for (const p of this.#saved.phones.filter((p) => !this.#devices.pairedPeer(p.peer))) this.#forget(p);
    const known = new Set(this.#saved.phones.map((p) => p.peer));
    for (const d of this.#devices.connectPeers())
      if (!known.has(d.peer)) await this.#devices.revoke(d.deviceId).catch(() => {});
    for (const p of this.#saved.phones) this.#connect(p);
    void this.#flush();
    this.#changed();
  }

  /** Writes what the record is when its turn comes, so the last write always has the last state. */
  #save(): Promise<void> {
    const write = this.#writes.then(async () => {
      const { account, revoke, remove } = this.#saved;
      this.#unsaved = true;
      await this.#vault.write(account || revoke.length || remove.length ? JSON.stringify(this.#saved) : null);
      this.#unsaved = false;
    });
    this.#writes = write.catch(() => {
      this.#log.warn('the Connect account could not be saved');
    });
    return write;
  }

  /** One account change at a time. Removing a phone and stopping never wait for this. */
  async #exclusive<T>(run: () => Promise<T>): Promise<T> {
    if (this.#closed) return fail('conflict', 'The app is closing.');
    if (this.#busy) return fail('conflict', 'Still working on the last change. Try again in a moment.');
    this.#busy = true;
    try {
      return await run();
    } catch (error) {
      if (error instanceof RpcFailure) throw error;
      return this.#explain(error);
    } finally {
      this.#busy = false;
    }
  }

  #explain(error: unknown, session = ''): never {
    switch (relayStatus(error)) {
      case 401:
        this.#lost(session);
        return fail('conflict', 'This account no longer exists. Turn Connect on again.');
      case 402:
        void this.#needs.refused();
        return fail('conflict', 'A subscription is needed to connect phones.');
      case 409:
        return fail('conflict', `Up to ${MAX_PHONES} phones can be paired. Remove one first.`);
      case 429:
        return fail('rate_limited', 'Too many attempts. Try again in a few minutes.');
      default:
        return fail('conflict', 'Connect could not be reached. Check the internet connection and try again.');
    }
  }

  async #protected(): Promise<void> {
    try {
      await this.#vault.check();
    } catch {
      this.#storage = false;
      this.#changed();
      return fail(
        'unsupported',
        'This computer has no unlocked password store, so the account cannot be kept safely.',
      );
    }
    // It was locked at launch and is open now: use what it holds instead of writing over it.
    if (!this.#storage) await this.load();
    if (!this.#storage) return fail('conflict', 'The saved Connect account cannot be opened.');
  }

  /* ---------------- account ---------------- */

  turnOn(): Promise<ConnectStatus> {
    return this.#exclusive(async () => {
      await this.#protected();
      if (this.#saved.account && !this.#gone) return this.status();
      await this.#adopt(await this.#relay.register(), true);
      return this.status();
    });
  }

  recover(code: string): Promise<ConnectStatus> {
    return this.#exclusive(async () => {
      await this.#protected();
      if (this.#saved.account && !this.#gone)
        return fail('conflict', 'Turn Connect off on this computer first.');
      let account: Awaited<ReturnType<ConnectRelay['recover']>>;
      try {
        account = await this.#relay.recover(code);
      } catch (error) {
        const status = relayStatus(error);
        if (status === 401 || status === 403) return fail('bad_request', 'This recovery code does not work.');
        throw error;
      }
      await this.#adopt(account, false);
      return this.status();
    });
  }

  /** `fresh`: nobody has used this account yet, so it can be given back. A recovered one must never be deleted here. */
  async #adopt(account: { session: string; recovery: string }, fresh: boolean): Promise<void> {
    await this.#unpairAll();
    // Phones of an account that is gone have no route left to revoke.
    this.#saved = { ...this.#saved, account, phones: [], revoke: [] };
    this.#gone = false;
    this.#needs.reset();
    try {
      await this.#save();
    } catch {
      if (!fresh) {
        this.#changed();
        return fail(
          'conflict',
          'Connect moved here, but that could not be saved. Write down the new recovery code before you close the app, then choose Try again.',
        );
      }
      this.#saved = { ...this.#saved, account: null };
      void this.#relay.remove(account.session).catch(() => {});
      this.#changed();
      return fail('conflict', 'The account could not be saved on this computer.');
    }
    this.#changed();
  }

  turnOff(): Promise<ConnectStatus> {
    return this.#exclusive(async () => {
      const { account } = this.#saved;
      this.pairing.cancel();
      await this.#unpairAll();
      this.#saved = {
        account: null,
        phones: [],
        revoke: [],
        remove:
          account && !this.#gone ? [...this.#saved.remove, account.session].slice(-8) : this.#saved.remove,
      };
      this.#gone = false;
      this.#needs.reset();
      this.#changed();
      const saved = await this.#save().then(
        () => true,
        () => false,
      );
      // An unreadable record is gone now. The next Turn on starts clean.
      if (saved) this.#storage = true;
      // The relay hears of it either way.
      await this.#flush();
      return saved ? this.status() : fail('conflict', 'Connect is off, but that could not be saved.');
    });
  }

  recoveryCode(): { code: string } {
    const { account } = this.#saved;
    if (!account || this.#gone) return fail('conflict', 'Turn Connect on first.');
    return { code: account.recovery };
  }

  /** The devices go first. A failed write leaves them blocked and listed for another try. */
  async #unpairAll(): Promise<void> {
    for (const link of this.#links.values()) link.transport.stop();
    this.#links.clear();
    this.#watching();
    for (const { deviceId } of this.#devices.connectPeers())
      await this.#devices.revoke(deviceId).catch(() => {
        this.#log.warn('a Connect phone could not be removed from disk', { deviceId });
      });
  }

  /** 401: the relay does not know this account. Stop asking, and let the user decide what happens next. */
  #lost(session: string): void {
    // A late answer about an earlier account says nothing about this one.
    if (this.#gone || this.#saved.account?.session !== session) return;
    this.#gone = true;
    this.pairing.cancel();
    for (const link of this.#links.values()) link.transport.stop();
    this.#links.clear();
    this.#watching();
    this.#changed();
  }

  /* ---------------- subscription ---------------- */

  async plan(): Promise<ConnectPlan> {
    const session = this.#session();
    try {
      const plan = await this.#relay.plan(session);
      if (this.#saved.account?.session !== session) return fail('conflict', 'Turn Connect on first.');
      this.#needs.said(plan);
      return plan;
    } catch (error) {
      if (error instanceof RpcFailure) throw error;
      return this.#explain(error, session);
    }
  }

  async checkout(choice: ParsedParams<'connect.checkout'>): Promise<{ url: string }> {
    const session = this.#session();
    try {
      return await this.#relay.checkout(session, choice);
    } catch (error) {
      if (relayStatus(error) === 409) return fail('conflict', 'This account already has a subscription.');
      return this.#explain(error, session);
    }
  }

  /** What the relay knows this computer by, and the phones that are paired. Null while Connect is off. */
  room(): { object: string; phones: RoomPhone[] } | null {
    const { account, phones } = this.#saved;
    if (!account || this.#gone || this.#closed) return null;
    return {
      object: connectObject(account.session),
      phones: phones.flatMap(({ route, peer, confirmed }) => {
        const deviceId = confirmed && this.#devices.pairedPeer(peer);
        return deviceId && this.#devices.has(deviceId) ? [{ route, peer, deviceId }] : [];
      }),
    };
  }

  /** Brings the relay a proof that the account has a subscription. 200: it has it. 0: nobody knows. */
  async entitle(token: string, routes: string[]): Promise<number> {
    const session = this.#saved.account?.session;
    if (!session || this.#gone || this.#closed) return 401;
    try {
      await this.#relay.entitle(session, token, routes);
    } catch (error) {
      const status = relayStatus(error);
      if (status === 401) this.#lost(session);
      return status;
    }
    // Also a phone that had no place until now.
    this.#needs.settled();
    this.#redial('offline');
    return 200;
  }

  #session(): string {
    const { account } = this.#saved;
    if (!account || this.#gone || this.#closed) return fail('conflict', 'Turn Connect on first.');
    return account.session;
  }

  /* ---------------- links ---------------- */

  async retry(): Promise<ConnectStatus> {
    if (!this.#storage) await this.load();
    else if (this.#unsaved) await this.#save().catch(() => {});
    this.#redial();
    return this.status();
  }

  #redial(only?: 'offline'): void {
    for (const link of this.#links.values()) if (!only || link.state === only) link.transport.redial();
    this.#flushWait = RETRY_MS;
    void this.#flush();
  }

  /** Only while there is a link to keep. */
  #watching(): void {
    if (this.#links.size && !this.#closed) this.#unwatch ??= this.#watch(() => this.#redial());
    else {
      this.#unwatch?.();
      this.#unwatch = undefined;
    }
  }

  #connect(p: Phone): void {
    const { account } = this.#saved;
    if (!account || this.#closed || this.#links.has(p.peer)) return;
    const { session } = account;
    /** Only 401, 402 and 410 mean something. After any other failure the pairing stays and the link tries again. */
    const checked = async <T>(call: Promise<T>): Promise<T | null> => {
      try {
        return await call;
      } catch (error) {
        const current = this.#links.get(p.peer)?.phone === p;
        const status = relayStatus(error);
        if (![401, 402, 410].includes(status)) throw error;
        if (!current) return null;
        if (status === 401) this.#lost(session);
        else if (status === 402) {
          link.state = 'offline';
          void this.#needs.refused();
        } else this.#drop(p);
        return null;
      }
    };
    const link: Link = {
      phone: p,
      state: 'connecting',
      transport: startConnect(
        {
          peer: p.peer,
          privateKey: Buffer.from(p.key, 'base64'),
          grant: async (signal) => {
            // Let the constructor below register this link first.
            await Promise.resolve();
            if (!p.confirmed) {
              if (!(await checked(this.#relay.confirm(session, p.route, signal))) || signal.aborted)
                return null;
              p.confirmed = true;
              await this.#save();
            }
            const lease = await checked(this.#relay.grant(session, p.route, signal));
            if (lease) this.#needs.settled();
            return lease;
          },
          renew: async (signal) => {
            return checked(this.#relay.renew(session, p.route, signal));
          },
          state: (state) => {
            if (link.state === state) return;
            link.state = state;
            this.#changed();
          },
        },
        (socket) => {
          link.socket = socket;
          socket.once('close', () => {
            if (link.socket === socket) link.socket = undefined;
          });
          this.#accept(socket);
        },
        this.#dial,
      ),
    };
    this.#links.set(p.peer, link);
    this.#watching();
  }

  #disconnect(p: Phone): void {
    const link = this.#links.get(p.peer);
    if (link?.phone !== p) return;
    this.#links.delete(p.peer);
    link.transport.stop();
    this.#watching();
  }

  /** Take a phone out of the record and remember to tell the relay. The other phones notice nothing. */
  #forget(p: Phone): void {
    this.#disconnect(p);
    if (!this.#saved.phones.includes(p)) return;
    this.#saved.phones = this.#saved.phones.filter((other) => other !== p);
    this.#saved.revoke = [...this.#saved.revoke, p.route].slice(-64);
    void this.#save().catch(() => {});
    void this.#flush();
    this.#changed();
  }

  /** The route is gone on the relay (410), so this phone can never come back. */
  #drop(p: Phone): void {
    const deviceId = this.#devices.pairedPeer(p.peer);
    this.pairing.dropped(p);
    if (deviceId) void this.#devices.revoke(deviceId).catch(() => {});
    this.#forget(p);
    // An account that moved to another computer also answers 410 here. Only an account request tells them apart.
    const session = this.#saved.account?.session;
    if (session)
      void this.#relay.plan(session).catch((error) => {
        if (relayStatus(error) === 401) this.#lost(session);
      });
  }

  /** The device registry has already ended this phone's authority. `self`: its receipt is still on the way. */
  unpaired(peer: string, self: boolean): void {
    const p = this.#saved.phones.find((other) => other.peer === peer);
    if (!p) return;
    const socket = this.#links.get(peer)?.socket;
    if (!self || !socket) {
      this.#forget(p);
      return;
    }
    socket.once('close', () => {
      this.#disconnect(p);
      setTimeout(() => this.#forget(p), RECEIPT_MS).unref();
    });
  }

  /** Tell the relay about everything that ended while it did not answer. */
  async #flush(): Promise<void> {
    if (this.#flushing || this.#closed) return;
    const { account, revoke, remove } = this.#saved;
    if (!revoke.length && !remove.length) return;
    this.#flushing = true;
    clearTimeout(this.#flushTimer);
    let failed = false;
    const settled = async (call: Promise<unknown>) => {
      try {
        await call;
        return true;
      } catch (error) {
        const done = [401, 410].includes(relayStatus(error));
        failed ||= !done;
        return done;
      }
    };
    try {
      for (const session of remove)
        if (await settled(this.#relay.remove(session)))
          this.#saved.remove = this.#saved.remove.filter((other) => other !== session);
      // Without an account its routes went with it.
      for (const route of revoke)
        if (!account || (await settled(this.#relay.revoke(account.session, route))))
          this.#saved.revoke = this.#saved.revoke.filter((other) => other !== route);
      if (!this.#closed) await this.#save().catch(() => {});
    } finally {
      this.#flushing = false;
    }
    if (this.#closed) return;
    if (failed) {
      this.#flushTimer = setTimeout(() => void this.#flush(), this.#flushWait).unref();
      this.#flushWait = Math.min(MAX_RETRY_MS, this.#flushWait * 2);
    } else {
      this.#flushWait = RETRY_MS;
      // Something may have ended while these were on their way.
      if (this.#saved.revoke.length || this.#saved.remove.length) void this.#flush();
    }
  }

  /* ---------------- shutdown ---------------- */

  /** Sockets close at once. A pairing that nobody confirmed is cleaned up by the next `load`. */
  close(): Promise<void> {
    if (!this.#closed) {
      this.#closed = true;
      this.pairing.close();
      clearTimeout(this.#flushTimer);
      this.#needs.reset();
      for (const link of this.#links.values()) link.transport.stop();
      this.#links.clear();
      this.#watching();
    }
    return this.#writes;
  }
}
