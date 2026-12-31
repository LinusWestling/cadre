import { setTimeout as sleep } from 'node:timers/promises';
import {
  buildConnectQr,
  type ConnectInvitation,
  type ConnectStatus,
  connectJoinDigest,
  connectObject,
  connectProtocol,
  deriveConnectPairing,
  newConnectSecret,
  verifyConnectMac,
} from '@aieditor/shared';
import { fail, RpcFailure } from '../../core/errors.ts';
import type { EventBus } from '../../core/events.ts';
import type { Logger } from '../../core/log.ts';
import { type ConnectRelay, relayStatus } from './connectRelay.ts';
import type { Devices } from './devices.ts';

const POLL_MS = 1500;
/** The relay decides when a QR ends. Never believe it for longer than the contract says. */
const INVITE_MS = 10 * 60_000;
/** From the scan until the words are confirmed. */
const JOINED_MS = 5 * 60_000;

/** One phone's route, with the keys made for that phone alone. */
export interface Phone {
  route: string;
  peer: string;
  desktop: string;
  key: string;
  confirmed: boolean;
}

/** What an invitation may ask of the service that owns the account. */
interface Account {
  /** The current session. Fails while Connect is off or busy. */
  session(): string;
  /** Fails when every place is taken. */
  room(): void;
  phones(): Phone[];
  add(phone: Phone): Promise<void>;
  connect(phone: Phone): void;
  forget(phone: Phone): void;
  revoke(route: string): void;
  flush(): Promise<void>;
  lost(session: string): void;
  explain(error: unknown, session: string): never;
  changed(): void;
  closed(): boolean;
}

interface Invitation {
  state: NonNullable<ConnectStatus['pairing']>;
  stop: AbortController;
  route?: string;
  phone?: Phone;
  code?: string;
  pairingId?: string;
  timer?: NodeJS.Timeout;
}

/** The open QR, from drawing it until both screens showed the same words. At most one at a time. */
export class ConnectPairing {
  readonly #relay: ConnectRelay;
  readonly #devices: Devices;
  readonly #log: Logger;
  readonly #own: Account;
  readonly #pollMs: number;
  readonly #unsubscribe: () => void;
  #open?: Invitation;
  #inviting: Promise<unknown> = Promise.resolve();

  constructor(
    deps: { relay: ConnectRelay; devices: Devices; bus: EventBus; log: Logger; pollMs?: number },
    account: Account,
  ) {
    this.#relay = deps.relay;
    this.#devices = deps.devices;
    this.#log = deps.log;
    this.#own = account;
    this.#pollMs = deps.pollMs ?? POLL_MS;
    this.#unsubscribe = deps.bus.onAny((topic, data) => {
      if (topic === 'pairing.pending') this.#pending(data as { pairingId: string; connect?: true });
      if (topic === 'pairing.resolved') this.#resolved(data as { pairingId: string; outcome: string });
    });
  }

  get state(): ConnectStatus['pairing'] {
    return this.#open?.state;
  }

  /** The route ended on the relay before anyone confirmed the words. */
  dropped(phone: Phone): void {
    if (this.#open?.phone === phone) this.#end('expired');
  }

  close(): void {
    this.#unsubscribe();
    this.#open?.stop.abort();
    clearTimeout(this.#open?.timer);
    this.#devices.cancel(true);
  }

  /** A QR for one more phone. The secret leaves this function only as the text to draw. */
  pair(): Promise<ConnectInvitation> {
    // In turn: the relay keeps only the invitation that arrives last.
    const next = this.#inviting.then(() => this.#invite());
    this.#inviting = next.catch(() => {});
    return next;
  }

  async #invite(): Promise<ConnectInvitation> {
    const session = this.#own.session();
    this.#end();
    this.#own.room();
    const pairing: Invitation = { state: 'waiting', stop: new AbortController() };
    this.#open = pairing;
    // A phone removed a moment ago can still take up a place there.
    await this.#own.flush();
    try {
      if (pairing.stop.signal.aborted) return fail('conflict', 'Pairing was cancelled.');
      const { generateIdentity } = await connectProtocol();
      const identity = await generateIdentity();
      const secret = newConnectSecret();
      const { join, pin, code } = await deriveConnectPairing(secret);
      const invited = await this.#relay.invite(session, await connectJoinDigest(join));
      if (this.#open !== pairing || this.#own.closed()) {
        void this.#relay.revoke(session, invited.route).catch(() => {});
        return fail('conflict', 'Pairing was cancelled.');
      }
      pairing.route = invited.route;
      const object = connectObject(session);
      // Our own clock from here on: this computer's and the relay's may disagree by minutes.
      pairing.timer = setTimeout(() => this.#end('expired', pairing), INVITE_MS).unref();
      void this.#awaitPhone(pairing, invited.route, async ({ peer, mac }) => {
        if (!(await verifyConnectMac(pin, object, identity.id, peer, mac)) || peer === identity.id)
          return null;
        return {
          code,
          phone: {
            route: invited.route,
            peer,
            desktop: identity.id,
            key: Buffer.from(identity.privateKey).toString('base64'),
            confirmed: false,
          },
        };
      });
      this.#own.changed();
      return {
        qr: buildConnectQr({ object, desktop: identity.id, secret }),
        expiresAt: new Date(Date.now() + INVITE_MS).toISOString(),
      };
    } catch (error) {
      if (this.#open === pairing) this.#end();
      return error instanceof RpcFailure
        ? fail(error.code, error.message)
        : this.#own.explain(error, session);
    }
  }

  /** Ask the relay whether a phone scanned the QR. Everything it says is checked against the QR's own secret. */
  async #awaitPhone(
    pairing: Invitation,
    route: string,
    verify: (reply: { peer: string; mac: string }) => Promise<{ phone: Phone; code: string } | null>,
  ): Promise<void> {
    const { signal } = pairing.stop;
    const session = this.#own.session();
    while (!signal.aborted) {
      await sleep(this.#pollMs, undefined, { signal, ref: false }).catch(() => {});
      if (signal.aborted) return;
      let reply: Awaited<ReturnType<ConnectRelay['route']>>;
      try {
        reply = await this.#relay.route(session, route, signal);
      } catch (error) {
        const status = relayStatus(error);
        if (signal.aborted) return;
        if (status === 401) return this.#own.lost(session);
        if (status === 410) return this.#end('expired', pairing);
        continue;
      }
      if (signal.aborted) return;
      if (!reply.peer) continue;
      const verified = await verify(reply).catch(() => null);
      if (signal.aborted) return;
      if (!verified) {
        this.#log.warn('a phone without the right proof tried to pair');
        return this.#end('tampered', pairing);
      }
      return this.#joined(pairing, verified);
    }
  }

  async #joined(pairing: Invitation, { phone: p, code }: { phone: Phone; code: string }): Promise<void> {
    if (this.#own.phones().some((other) => other.peer === p.peer) || this.#devices.pairedPeer(p.peer))
      return this.#end('failed', pairing);
    pairing.phone = p;
    pairing.code = code;
    pairing.route = undefined;
    try {
      await this.#own.add(p);
    } catch {
      this.#end('failed', pairing);
      return;
    }
    if (this.#open !== pairing || pairing.stop.signal.aborted || this.#own.closed()) return;
    clearTimeout(pairing.timer);
    pairing.timer = setTimeout(() => this.#end('expired', pairing), JOINED_MS).unref();
    pairing.state = 'joined';
    this.#devices.startConnect(p.peer, code);
    this.#own.connect(p);
    this.#own.changed();
  }

  #pending({ pairingId, connect }: { pairingId: string; connect?: true }): void {
    if (connect && this.#open?.state === 'joined') this.#open.pairingId = pairingId;
  }

  #resolved({ pairingId, outcome }: { pairingId: string; outcome: string }): void {
    const pairing = this.#open;
    if (!pairing || pairing.pairingId !== pairingId) return;
    pairing.pairingId = undefined;
    if (outcome === 'paired') {
      clearTimeout(pairing.timer);
      pairing.stop.abort();
      this.#open = undefined;
      this.#own.changed();
    } else if (outcome === 'cancelled' && pairing.phone && pairing.code) {
      // The phone lost its connection while the words were shown. It is still the phone that scanned the QR.
      this.#devices.startConnect(pairing.phone.peer, pairing.code);
    } else this.#end(outcome === 'expired' ? 'expired' : undefined, pairing);
  }

  cancel(): void {
    this.#end();
    this.#own.changed();
  }

  /** `outcome` stays visible until the next QR or until the panel closes. */
  #end(outcome?: 'tampered' | 'expired' | 'failed', only?: Invitation): void {
    const pairing = this.#open;
    if (!pairing || (only && only !== pairing)) return;
    this.#open = undefined;
    pairing.stop.abort();
    clearTimeout(pairing.timer);
    this.#devices.cancel(true);
    const p = pairing.phone;
    if (p && !this.#devices.pairedPeer(p.peer)) this.#own.forget(p);
    else if (pairing.route) this.#own.revoke(pairing.route);
    if (!outcome) return;
    this.#open = { state: outcome, stop: pairing.stop };
    this.#own.changed();
  }
}
