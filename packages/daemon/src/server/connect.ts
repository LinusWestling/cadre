import { EventEmitter } from 'node:events';
import {
  APP_SLUG,
  type ConnectChannel,
  type ConnectIdentity,
  connectProtocol,
  type RpcResponse,
} from '@aieditor/shared';
import WebSocket from 'ws';

export interface ConnectHost {
  /** Supplied only by an opted-in, trusted host. No environment, renderer or relay configuration. */
  credentials(signal: AbortSignal): Promise<(ConnectIdentity & { grant: string; expiresAt?: number }) | null>;
  compressStatus?: boolean;
}

/** Stop the transport, and restart it after sign-in, purchase, restore, recovery or a resumed computer. */
export interface ConnectTransport {
  (): void;
  restart(): void;
}

const MAX_RAW_BUFFERED = 1024 * 1024;
const MAX_PENDING = 8 * 1024 * 1024;
const BUFFER_RECHECK_MS = 10;
const SEND_TIMEOUT_MS = 8000;

/** A presence that lasted this long was healthy, so an unexpected close is ordinary idle rotation. */
const HEALTHY_MS = 5000;
/** Reconnect promptly after ordinary rotation. Exponential backoff is reserved for failures. */
const ROTATE_MS = 250;
const FAILURE_MS = 1000;
const MAX_FAILURE_MS = 30000;
/** Rotate before a known expiry so a phone never joins a nearly spent grant. */
const RENEW_MARGIN_MS = 60_000;
/** A relay retires a pair at expiry, so a close around then is a rollover, not a failure. */
const EXPIRY_TOLERANCE_MS = 2000;
/** A suspended process resumes with a late timer. Treat that jump as a lost socket. */
const WATCHDOG_MS = 30_000;

export const CONNECT_URL = `wss://connect.${APP_SLUG}.norrbits.com/connect/v1/socket`;

function dial(grant: string) {
  return new WebSocket(CONNECT_URL, {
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
  readonly #compressStatus: boolean;
  readonly #raw: Pick<WebSocket, 'bufferedAmount'>;

  constructor(
    peer: string,
    channel: ConnectChannel,
    raw: Pick<WebSocket, 'bufferedAmount'>,
    compressStatus: boolean,
  ) {
    super();
    this.peer = peer;
    this.#channel = channel;
    this.#raw = raw;
    this.#compressStatus = compressStatus;
  }

  get bufferedAmount() {
    return this.#raw.bufferedAmount;
  }
  send(json: string, status = false) {
    if (this.readyState === this.OPEN) this.#channel.send(json, status && this.#compressStatus);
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
 * Every attempt obtains a fresh grant. A waiting desktop keeps its authenticated presence until the
 * relay retires it, then reconnects promptly: only a failed attempt backs off. Closing the daemon
 * cancels both a late lookup and an active socket.
 */
export function startConnect(
  host: ConnectHost,
  accept: (socket: ConnectSocket) => void,
  open = dial,
): ConnectTransport {
  let controller = new AbortController();
  let failures = 0;
  let retry: NodeJS.Timeout | undefined;
  let disconnect: (() => void) | undefined;

  const schedule = (ms: number) => {
    if (controller.signal.aborted) return;
    retry = setTimeout(() => void attempt(), ms);
    retry.unref();
  };
  // Exponential backoff with jitter, reserved for attempts that never became a healthy presence.
  const backoff = () => {
    const base = Math.min(MAX_FAILURE_MS, FAILURE_MS * 2 ** Math.min(failures, 10));
    failures++;
    schedule(Math.round(base / 2 + Math.random() * (base / 2)));
  };

  async function attempt() {
    // A restart supersedes pending credentials even if the host ignores cancellation.
    const { signal } = controller;
    try {
      const [credentials, protocol] = await Promise.all([host.credentials(signal), connectProtocol()]);
      // A host with nothing to offer waits for an explicit restart instead of hammering the relay.
      if (signal.aborted || !credentials) return;
      const { grant, peer, privateKey, expiresAt } = credentials;
      if (!/^[a-zA-Z0-9._~+/-]{1,2048}={0,2}$/.test(grant) || !peer || !privateKey.length) return;
      const raw = open(grant);
      let session: ConnectSocket | undefined;
      let secure: ConnectChannel | undefined;
      let done = false;
      let openedAt = 0;
      let renew: NodeJS.Timeout | undefined;
      let watchdog: NodeJS.Timeout | undefined;
      const queue: Uint8Array[] = [];
      let pendingBytes = 0;
      let sending = false;
      let sendTimeout: NodeJS.Timeout | undefined;
      let bufferRecheck: NodeJS.Timeout | undefined;
      let drainPromise: Promise<void> | undefined;
      let resolveDrain: (() => void) | undefined;
      const drained = () => {
        resolveDrain?.();
        resolveDrain = undefined;
        drainPromise = undefined;
      };
      // A deliberate rotation always reconnects promptly; an unexpected close is judged by how long
      // the presence lasted. Queued frames are dropped, never replayed onto the next socket.
      const finish = (rotate = false) => {
        if (done) return;
        done = true;
        disconnect = undefined;
        clearTimeout(sendTimeout);
        clearTimeout(bufferRecheck);
        clearTimeout(renew);
        clearInterval(watchdog);
        queue.length = 0;
        pendingBytes = 0;
        secure?.close();
        drained();
        session?.disconnected();
        raw.terminate();
        if (signal.aborted) return;
        // A grant shorter than the healthy threshold still rolls over promptly when the host
        // says when it expires; only an unexplained close is a failure.
        const expired =
          Number.isSafeInteger(expiresAt) && Date.now() >= (expiresAt as number) - EXPIRY_TOLERANCE_MS;
        if (rotate || expired || (openedAt > 0 && performance.now() - openedAt >= HEALTHY_MS)) {
          failures = 0;
          schedule(ROTATE_MS);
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
            pendingBytes -= data.length;
            sending = false;
            if (pendingBytes === 0) drained();
            else queueMicrotask(pump);
          });
        } catch {
          finish();
        }
      };
      disconnect = () => finish();
      raw
        .on('error', () => finish())
        .on('close', () => finish())
        .on('ping', () => finish())
        .on('pong', () => finish());
      raw.on('open', () => {
        if (done) return;
        openedAt = performance.now();
        // A sleeping computer resumes with a dead socket that still looks open locally.
        let last = openedAt;
        watchdog = setInterval(() => {
          const now = performance.now();
          if (now - last > WATCHDOG_MS * 2) finish(true);
          last = now;
        }, WATCHDOG_MS).unref();
        // Rotate ahead of a known expiry. A grant already inside the margin is left to expire.
        const lifetime = Number.isSafeInteger(expiresAt) ? (expiresAt as number) - Date.now() : 0;
        if (lifetime > RENEW_MARGIN_MS)
          renew = setTimeout(() => finish(true), lifetime - RENEW_MARGIN_MS).unref();
        secure = protocol.channel({
          side: 'desktop',
          peer,
          privateKey,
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
            session = new ConnectSocket(peer, secure, raw, host.compressStatus === true);
            accept(session);
          },
          message(json) {
            session?.emit('message', json, false);
          },
          close: () => finish(),
        });
      });
      raw.on('message', (data, binary) => {
        if (!secure || !binary || !Buffer.isBuffer(data)) return finish();
        secure.receive(data);
      });
    } catch {
      if (!signal.aborted) backoff();
    }
  }
  void attempt();
  const stop = (() => {
    controller.abort();
    clearTimeout(retry);
    disconnect?.();
  }) as ConnectTransport;
  stop.restart = () => {
    if (controller.signal.aborted) return;
    stop();
    controller = new AbortController();
    failures = 0;
    schedule(0);
  };
  return stop;
}
