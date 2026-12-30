import { type ConnectEnrollment, connectProtocol, type ParsedParams } from '@aieditor/shared';
import { fail, RpcFailure } from '../../core/errors.ts';
import { type ConnectSocket, startConnect } from '../../server/connect.ts';
import type { Devices } from './devices.ts';

type Grant = { grant: string; expiresAt: number };

/** Explicit development host. No provider, endpoint, keys or grants from RPC. */
export interface DesktopBetaHost {
  desktop: {
    account: string;
    claim(route: string): boolean | Promise<boolean>;
    revoked(route: string): AbortSignal;
    revoke(route: string): void | Promise<void>;
    grant(route: string, signal: AbortSignal): Grant | null | Promise<Grant | null>;
  };
  vault: {
    read(): string | null | Promise<string | null>;
    write(value: string | null): void | Promise<void>;
  };
  open?: Parameters<typeof startConnect>[2];
}

interface Link {
  account: string;
  route: string;
  peer: string;
  key: string;
  desktopId: string;
}

export class Enrollment {
  readonly #changed: () => void;
  readonly #host: DesktopBetaHost;
  readonly #devices: Devices;
  readonly #accept: (socket: ConnectSocket) => void;
  #link?: Link;
  #stop?: () => void;
  #restart?: () => void;
  #socket?: ConnectSocket;
  #timer?: NodeJS.Timeout;
  #closed = false;
  #closing?: Promise<void>;
  #blocked = false;
  #needsAccess = false;
  #writes = Promise.resolve();

  constructor(
    host: DesktopBetaHost,
    devices: Devices,
    accept: (socket: ConnectSocket) => void,
    changed: () => void,
  ) {
    this.#changed = changed;
    this.#host = host;
    this.#devices = devices;
    this.#accept = accept;
  }

  load() {
    this.#writes = this.#writes.then(async () => {
      try {
        await this.#restore();
      } catch {
        this.#blocked = true;
      }
    });
    return this.#writes;
  }

  async #restore() {
    if (this.#closed) return;
    const data = await this.#host.vault.read();
    if (!data || this.#closed) return;
    const link: Link = JSON.parse(data);
    const protocol = await connectProtocol();
    if (
      !protocol.validPin(link.peer) ||
      protocol.identityId(Buffer.from(link.key, 'base64')) !== link.desktopId ||
      link.peer === link.desktopId ||
      typeof link.route !== 'string'
    )
      throw Error();
    if (this.#closed) return;
    this.#link = link;
    // Do not resume a half-finished pairing or a removed phone after a crash.
    if (
      link.account !== this.#host.desktop.account ||
      !this.#devices.pairedPeer(link.peer) ||
      this.#host.desktop.revoked(link.route).aborted
    )
      await this.#remove();
    else this.#start(link);
  }

  #status(): ConnectEnrollment {
    const account = this.#host.desktop.account;
    if (this.#blocked) return { account, state: 'unavailable' };
    if (!this.#link) return { account, state: 'off' };
    return {
      account,
      desktopId: this.#link.desktopId,
      needsAccess: this.#needsAccess,
      state: this.#devices.pairedPeer(this.#link.peer) ? 'paired' : 'waiting',
    };
  }

  pairingPeer() {
    const peer = this.#link?.peer;
    if (!peer || this.#closed || this.#blocked || this.#devices.pairedPeer(peer))
      return fail('conflict', 'Start a new Connect invitation first.');
    return peer;
  }

  run(request: ParsedParams<'connect.enrollment'>, expected?: Link) {
    const op = this.#writes
      .then(async () => {
        if (this.#closed) return fail('conflict', 'The app is closing.');
        if (expected && expected !== this.#link) return this.#status();
        if (request.action === 'remove') {
          await this.#remove();
          return this.#status();
        }
        if (request.action === 'restart' && this.#link && !this.#blocked) {
          // A denied lookup has settled. Otherwise replace the transport so an
          // in-flight lookup cannot open a second socket after manual recovery.
          if (this.#needsAccess && this.#restart) {
            this.#needsAccess = false;
            this.#restart();
          } else this.#start(this.#link);
        }
        if (request.action === 'link') {
          if (this.#link || this.#blocked) return fail('conflict', 'Remove the old Connect pairing first.');
          const [route, peer] = request.invitation.split(':');
          const protocol = await connectProtocol();
          if (!route || !peer || !protocol.validPin(peer))
            return fail('bad_request', 'Invalid phone identity.');
          const { id, privateKey } = await protocol.generateIdentity();
          const { desktop, vault } = this.#host;
          if (this.#closed || peer === id || this.#devices.pairedPeer(peer) || !(await desktop.claim(route)))
            return fail('conflict', 'Ask this phone for a new invitation.');
          const link = {
            account: desktop.account,
            peer,
            route,
            desktopId: id,
            key: Buffer.from(privateKey).toString('base64'),
          };
          this.#link = link;
          this.#blocked = true;
          try {
            if (!this.#closed) await vault.write(JSON.stringify(link));
            if (this.#closed || desktop.revoked(route).aborted) throw Error();
            this.#blocked = false;
            this.#start(link);
            this.#timer = setTimeout(() => {
              if (this.#link === link && !this.#devices.pairedPeer(peer)) this.#retire();
            }, 5 * 60_000).unref();
          } catch {
            await this.#remove();
            throw Error();
          }
        }
        if (request.action !== 'status') this.#changed();
        return this.#status();
      })
      .catch((e: unknown) => {
        if (e instanceof RpcFailure) throw e;
        return fail('conflict', 'Connect is unavailable. Check secure storage and beta access.');
      });
    this.#writes = op.then(
      () => {},
      () => {},
    );
    return op;
  }

  #start(link: Link) {
    this.#disconnect();
    const { desktop, open } = this.#host;
    const revoked = desktop.revoked(link.route);
    if (revoked.aborted) return this.#retire();
    const retire = () => this.#retire();
    revoked.addEventListener('abort', retire, { once: true });
    const stop: { (): void; restart?: () => void } = startConnect(
      {
        credentials: async (signal) => {
          if (this.#blocked) return null;
          const lease = await desktop.grant(link.route, signal);
          if (signal.aborted || revoked.aborted || this.#blocked) return null;
          if (this.#needsAccess !== !lease) {
            this.#needsAccess = !lease;
            this.#changed();
          }
          if (!lease) return null;
          return {
            grant: lease.grant,
            expiresAt: lease.expiresAt,
            peer: link.peer,
            privateKey: Buffer.from(link.key, 'base64'),
          };
        },
      },
      (socket) => {
        this.#socket = socket;
        socket.once('close', () => {
          if (this.#socket === socket) this.#socket = undefined;
        });
        this.#accept(socket);
      },
      open,
    );
    this.#restart = stop.restart;
    this.#stop = () => {
      revoked.removeEventListener('abort', retire);
      stop();
    };
  }

  #disconnect() {
    this.#stop?.();
    this.#stop = undefined;
    this.#restart = undefined;
    this.#socket = undefined;
  }

  // Self-unpair has already killed device authority. Allow just the existing
  // encrypted removal receipt to drain before withdrawing the relay grants.
  unpaired(peer: string, self: boolean) {
    const link = this.#link;
    if (!link || link.peer !== peer) return;
    if (!self || !this.#socket) return this.#retire();
    this.#blocked = true;
    this.#socket.once('close', () => {
      if (this.#link !== link || this.#closed) return;
      // A successful raw write only handed the receipt to the kernel. Leave
      // the relay its final forwarding check, with no live desktop or retry.
      clearTimeout(this.#timer);
      this.#disconnect();
      this.#timer = setTimeout(() => {
        if (this.#link === link) this.#retire();
      }, 250).unref();
    });
  }

  #retire() {
    this.#blocked = true;
    this.#disconnect();
    this.#devices.cancel(true);
    void this.run({ action: 'remove' }, this.#link).catch(() => {});
  }

  async #remove() {
    clearTimeout(this.#timer);
    this.#disconnect();
    this.#devices.cancel(true);
    const link = this.#link;
    this.#blocked = true;
    try {
      if (link) {
        const { desktop } = this.#host;
        try {
          const device = this.#devices.pairedPeer(link.peer);
          if (device) await this.#devices.revoke(device);
        } finally {
          if (link.account === desktop.account && !desktop.revoked(link.route).aborted)
            await desktop.revoke(link.route);
        }
      }
      // On shutdown the record can be cleaned on next boot, which checks the local device first.
      if (!this.#closed) await this.#host.vault.write(null);
      this.#link = undefined;
      this.#blocked = false;
      this.#needsAccess = false;
    } finally {
      this.#changed();
    }
  }

  close() {
    if (this.#closing) return this.#closing;
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#disconnect();
    this.#devices.cancel(true);
    this.#closing = this.#writes.then(async () => {
      // A confirmed peer survives a client restart. A pending word check does not.
      if (this.#link && (this.#blocked || !this.#devices.pairedPeer(this.#link.peer)))
        await this.#remove().catch(() => {});
    });
    return this.#closing;
  }
}
