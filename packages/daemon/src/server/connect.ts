import { EventEmitter } from 'node:events';
import {
  APP_SLUG,
  type ConnectChannel,
  type ConnectIdentity,
  type ConnectTravel,
  connectProtocol,
  type RpcResponse,
} from '@aieditor/shared';
import WebSocket from 'ws';

export interface ConnectLease {
  grant: string;
  /** How long a socket opened with this grant lives, in ms. */
  lifetime: number;
  /** When it was made, by the relay's clock. Only to be compared with what `renew` answers. */
  madeAt?: number;
}

/** One phone's link. The keys and the pinned peer come from the sealed record, never from the relay. */
export interface ConnectHost extends ConnectIdentity {
  /** A fresh grant for one socket. Null waits for `redial`. A throw backs off. */
  grant(signal: AbortSignal): Promise<ConnectLease | null>;
  /** Extend the open socket: until when, by the relay's clock. A throw is tried again while the socket lives. */
  renew(signal: AbortSignal): Promise<number | null>;
  /** `ready`: the relay holds this computer's socket, so the phone can reach it. */
  state?(state: ConnectLinkState): void;
}

export type ConnectLinkState = 'connecting' | 'ready' | 'offline';
export type ConnectDial = (grant: string) => WebSocket;

export interface ConnectTransport {
  stop(): void;
  /** Replace the socket now: another network, a resumed computer or a restored subscription. */
  redial(): void;
}

const MAX_RAW_BUFFERED = 1024 * 1024;
/** The channel waits for each message, so more than this means it lost count. */
const MAX_PENDING = 1024 * 1024;
const BUFFER_RECHECK_MS = 10;
const SEND_TIMEOUT_MS = 8000;

/** The relay closes the desktop when the phone leaves. After a socket that lived this long, dial again at once. */
const HEALTHY_MS = 5000;
const REDIAL_MS = 100;
/** The relay has not let go of the old pair yet. */
const CONFLICT_MS = 1000;
const FAILURE_MS = 1000;
const MAX_FAILURE_MS = 30_000;
const OFFLINE_AFTER = 2;

const PING_MS = 20_000;
const PONG_MS = 10_000;
/** Our own large reply can hold the ping back on a slow uplink. Wait this many times more while data still leaves. */
const PONG_EXTRA = 3;
/** Renew this long before the socket would end, and keep trying until it does. */
const RENEW_BEFORE_MS = 5 * 60_000;
const RENEW_RETRY_MS = 5000;
const MAX_RENEW_RETRY_MS = 60_000;
/** The relay is not trusted with a timer of any length. */
const MAX_LEFT_MS = 24 * 60 * 60_000;

export const CONNECT_ORIGIN = `https://connect.${APP_SLUG}.norrbits.com`;

export function connectDial(origin = CONNECT_ORIGIN): ConnectDial {
  const url = `${origin.replace(/^http/, 'ws')}/v2/socket`;
  return (grant) =>
    new WebSocket(url, {
      headers: { Authorization: `Bearer ${grant}` },
      handshakeTimeout: 8000,
      followRedirects: false,
      perMessageDeflate: false,
      maxPayload: 65537,
      autoPong: false,
    });
}

/** Only encrypted frames reach the outbound relay. A relay close is never a device revocation. */
export class ConnectSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  readonly peer: string;
  readonly #channel: ConnectChannel;
  readonly #raw: Pick<WebSocket, 'bufferedAmount'>;

  constructor(peer: string, channel: ConnectChannel, raw: Pick<WebSocket, 'bufferedAmount'>) {
    super();
    this.peer = peer;
    this.#channel = channel;
    this.#raw = raw;
  }

  get bufferedAmount() {
    return this.#raw.bufferedAmount;
  }
  /** False: this frame was refused and nothing was sent. The connection stays. */
  send(json: string, travel?: ConnectTravel): boolean {
    return this.readyState === this.OPEN && this.#channel.send(json, travel);
  }
  close(code = 1000, reason?: string) {
    if (this.readyState !== this.OPEN) return;
    this.readyState = WebSocket.CLOSING;
    this.#channel.end(code, undefined, reason);
  }
  endWithReply(code: number, reply: RpcResponse) {
    if (this.readyState !== this.OPEN) return;
    this.readyState = WebSocket.CLOSING;
    this.#channel.end(code, reply);
  }
  terminate() {
    this.#channel.close();
  }
  disconnected() {
    this.readyState = 3;
    this.emit('close');
  }
}

/**
 * Keeps one authenticated presence at the relay. Every attempt obtains a fresh grant, renewal keeps the socket, and
 * only a failed attempt backs off. Stopping cancels both a late lookup and an active socket.
 */
export function startConnect(
  host: ConnectHost,
  accept: (socket: ConnectSocket) => void,
  open: ConnectDial = connectDial(),
): ConnectTransport {
  let stopped = false;
  let controller = new AbortController();
  let failures = 0;
  let retry: NodeJS.Timeout | undefined;
  let disconnect: (() => void) | undefined;
  let pacer: InstanceType<Awaited<ReturnType<typeof connectProtocol>>['ConnectPacer']> | undefined;

  const schedule = (ms: number) => {
    if (controller.signal.aborted) return;
    clearTimeout(retry);
    retry = setTimeout(() => void attempt(), ms);
    retry.unref();
  };
  // Exponential backoff with jitter, reserved for attempts that never became a healthy presence.
  const backoff = () => {
    const base = Math.min(MAX_FAILURE_MS, FAILURE_MS * 2 ** Math.min(failures, 10));
    failures++;
    host.state?.(failures >= OFFLINE_AFTER ? 'offline' : 'connecting');
    schedule(Math.round(base / 2 + Math.random() * (base / 2)));
  };

  async function attempt() {
    // A redial supersedes a pending grant even if the host ignores cancellation.
    const { signal } = controller;
    try {
      const leasedAt = performance.now();
      const [lease, protocol] = await Promise.all([host.grant(signal), connectProtocol()]);
      if (signal.aborted || !lease) return;
      const { peer, privateKey } = host;
      pacer ??= new protocol.ConnectPacer();
      const raw = open(lease.grant);
      let session: ConnectSocket | undefined;
      let secure: ConnectChannel | undefined;
      let done = false;
      let conflict = false;
      let openedAt: number | undefined;
      let ping: NodeJS.Timeout | undefined;
      let pong: NodeJS.Timeout | undefined;
      let renew: NodeJS.Timeout | undefined;
      const queue: Uint8Array[] = [];
      let pendingBytes = 0;
      let sending = false;
      let sent = 0;
      let sendTimeout: NodeJS.Timeout | undefined;
      let bufferRecheck: NodeJS.Timeout | undefined;
      let drainPromise: Promise<void> | undefined;
      let resolveDrain: (() => void) | undefined;
      const drained = () => {
        resolveDrain?.();
        resolveDrain = undefined;
        drainPromise = undefined;
      };
      // Queued frames are dropped, never replayed onto the next socket.
      const finish = () => {
        if (done) return;
        done = true;
        disconnect = undefined;
        for (const timer of [sendTimeout, bufferRecheck, ping, pong, renew]) clearTimeout(timer);
        queue.length = 0;
        pendingBytes = 0;
        secure?.close();
        drained();
        session?.disconnected();
        raw.terminate();
        if (signal.aborted) return;
        const lived = openedAt === undefined ? 0 : performance.now() - openedAt;
        if (conflict || (session && lived < HEALTHY_MS)) {
          host.state?.('connecting');
          schedule(CONFLICT_MS);
        } else if (lived >= HEALTHY_MS) {
          failures = 0;
          host.state?.('connecting');
          schedule(REDIAL_MS);
        } else backoff();
      };
      // Keep at most one binary message in ws. Only its callback frees bytes
      // and starts the next send, including those already encrypted before a close.
      const pump = () => {
        if (done || sending || bufferRecheck) return;
        const data = queue[0];
        if (!data) return;
        if (raw.readyState !== WebSocket.OPEN) return finish();
        sendTimeout ??= setTimeout(finish, SEND_TIMEOUT_MS).unref();
        if (raw.bufferedAmount + data.length > MAX_RAW_BUFFERED) {
          bufferRecheck = setTimeout(() => {
            bufferRecheck = undefined;
            pump();
          }, BUFFER_RECHECK_MS).unref();
          return;
        }
        queue.shift();
        sending = true;
        try {
          raw.send(data, { binary: true, compress: false }, (error) => {
            if (done) return;
            if (error) return finish();
            clearTimeout(sendTimeout);
            sendTimeout = undefined;
            sent++;
            pendingBytes -= data.length;
            sending = false;
            if (pendingBytes === 0) drained();
            else queueMicrotask(pump);
          });
        } catch {
          finish();
        }
      };
      const keepAlive = () => {
        ping = setTimeout(() => {
          const wait = (extra: number, before: number) => {
            pong = setTimeout(() => {
              if (extra > 0 && sent > before) wait(extra - 1, sent);
              else finish();
            }, PONG_MS).unref();
          };
          wait(PONG_EXTRA, sent);
          try {
            raw.send('ping', { binary: false, compress: false }, (error) => error && finish());
          } catch {
            finish();
          }
        }, PING_MS).unref();
      };
      // The times are the relay's, measured with our own clock from the moment of the grant: the two may disagree by
      // minutes. Near the end of a paid period a renewal gives less than the lifetime before it.
      const clock = lease.madeAt === undefined ? undefined : lease.madeAt - leasedAt;
      const renewAt = (from: number, lifetime: number) => {
        const before = Math.min(RENEW_BEFORE_MS, lifetime / 2);
        let wait = RENEW_RETRY_MS;
        const extend = async () => {
          const asked = performance.now();
          try {
            const ends = await host.renew(signal);
            if (done) return;
            const left = ends && clock !== undefined ? Math.max(0, ends - clock - asked) : lifetime;
            renewAt(asked, Math.min(MAX_LEFT_MS, left));
          } catch {
            if (done) return;
            renew = setTimeout(() => void extend(), wait).unref();
            wait = Math.min(MAX_RENEW_RETRY_MS, wait * 2);
          }
        };
        const ms = Math.max(1000, from + lifetime - before - performance.now());
        renew = setTimeout(() => void extend(), ms).unref();
      };
      disconnect = finish;
      const dialedAt = performance.now();
      raw
        .on('error', () => finish())
        .on('close', () => finish())
        .on('ping', () => finish())
        .on('pong', () => finish())
        .on('unexpected-response', (_request, response) => {
          conflict = response.statusCode === 409;
          finish();
        });
      raw.on('open', () => {
        if (done) return;
        openedAt = performance.now();
        host.state?.('ready');
        keepAlive();
        renewAt(dialedAt, lease.lifetime);
        secure = protocol.channel({
          side: 'desktop',
          peer,
          privateKey,
          pacer,
          write(data) {
            if (done || pendingBytes + data.length > MAX_PENDING) throw new Error('Connect backpressure');
            queue.push(data);
            pendingBytes += data.length;
            pump();
          },
          drain() {
            if (pendingBytes === 0) return;
            drainPromise ??= new Promise<void>((resolve) => {
              resolveDrain = resolve;
            });
            return drainPromise;
          },
          ready() {
            if (!secure || done) return;
            failures = 0;
            session = new ConnectSocket(peer, secure, raw);
            accept(session);
          },
          message(json) {
            session?.emit('message', json, false);
          },
          close: () => finish(),
        });
      });
      raw.on('message', (data, binary) => {
        if (!secure || !Buffer.isBuffer(data)) return finish();
        if (binary) return secure.receive(data);
        // The only text the relay may send is the answer we wait for.
        if (!pong || data.toString('latin1') !== 'pong') return finish();
        clearTimeout(pong);
        pong = undefined;
        keepAlive();
      });
    } catch {
      if (!signal.aborted) backoff();
    }
  }
  const cancel = () => {
    controller.abort();
    clearTimeout(retry);
    disconnect?.();
  };
  void attempt();
  return {
    stop() {
      stopped = true;
      cancel();
    },
    redial() {
      if (stopped) return;
      cancel();
      controller = new AbortController();
      failures = 0;
      host.state?.('connecting');
      schedule(0);
    },
  };
}
