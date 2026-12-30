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
  credentials(signal: AbortSignal): Promise<(ConnectIdentity & { grant: string }) | null>;
  compressStatus?: boolean;
}

export const CONNECT_URL = `wss://relay.${APP_SLUG}.norrbits.com/connect/v1/socket`;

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
  close(code = 1000) {
    this.#channel.end(code);
  }
  endWithReply(code: number, reply: RpcResponse) {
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

/** Every attempt obtains a fresh grant. Closing the daemon cancels both a late lookup and an active socket. */
export function startConnect(host: ConnectHost, accept: (socket: ConnectSocket) => void, open = dial) {
  const controller = new AbortController();
  const { signal } = controller;
  let delay = 1000;
  let retry: NodeJS.Timeout | undefined;
  let disconnect: (() => void) | undefined;

  const again = () => {
    if (signal.aborted) return;
    retry = setTimeout(() => void attempt(), delay);
    retry.unref();
    delay = Math.min(30000, delay * 2);
  };

  async function attempt() {
    try {
      const [credentials, protocol] = await Promise.all([host.credentials(signal), connectProtocol()]);
      if (signal.aborted || !credentials) return;
      const { grant, peer, privateKey } = credentials;
      if (!/^[a-zA-Z0-9._~+/-]{1,2048}={0,2}$/.test(grant) || !peer || !privateKey.length) return;
      const raw = open(grant);
      let session: ConnectSocket | undefined;
      let secure: ConnectChannel | undefined;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        disconnect = undefined;
        secure?.close();
        session?.disconnected();
        raw.terminate();
        again();
      };
      disconnect = finish;
      raw.on('error', finish).on('close', finish).on('ping', finish).on('pong', finish);
      raw.on('open', () => {
        if (done) return;
        secure = protocol.channel({
          side: 'desktop',
          peer,
          privateKey,
          write(data) {
            if (done || raw.readyState !== WebSocket.OPEN || raw.bufferedAmount + data.length > 1024 * 1024)
              throw new Error('Connect backpressure');
            raw.send(data, { binary: true, compress: false }, (error) => {
              if (error) finish();
            });
          },
          ready() {
            if (!secure || done) return;
            delay = 1000;
            session = new ConnectSocket(peer, secure, raw, host.compressStatus === true);
            accept(session);
          },
          message(json) {
            session?.emit('message', json, false);
          },
          close: finish,
        });
      });
      raw.on('message', (data, binary) => {
        if (!secure || !binary || !Buffer.isBuffer(data)) return finish();
        secure.receive(data);
      });
    } catch {
      again();
    }
  }
  void attempt();
  return () => {
    controller.abort();
    clearTimeout(retry);
    disconnect?.();
  };
}
