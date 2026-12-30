import { generateKeyPair, privateKeyFromProtobuf, privateKeyToProtobuf } from '@libp2p/crypto/keys';
import type { Logger, Upgrader } from '@libp2p/interface';
import { noise } from '@libp2p/noise';
import { peerIdFromPublicKey, peerIdFromString } from '@libp2p/peer-id';
import { AbstractMessageStream } from '@libp2p/utils';
import type { Uint8ArrayList } from 'uint8arraylist';
import { APP_SLUG } from './app.ts';
import { ConnectFrames } from './connectFrames.ts';
import type { RpcResponse } from './protocol.ts';

export interface ConnectIdentity {
  privateKey: Uint8Array;
  /** Provisioned out of band. Never learn this from the relay. */
  peer: string;
}

export async function generateIdentity() {
  const key = await generateKeyPair('Ed25519');
  return { privateKey: privateKeyToProtobuf(key), id: peerIdFromPublicKey(key.publicKey).toString() };
}

interface Options extends ConnectIdentity {
  side: 'phone' | 'desktop';
  /** Synchronously accept a bounded binary message or throw to disconnect. */
  write(data: Uint8Array): void;
  ready(): void;
  message(json: string): void;
  close(authenticatedCode?: number): void;
}

const noop = () => {};
const silent: Logger = Object.assign(noop, {
  trace: noop,
  error: noop,
  enabled: false,
  newScope: (): Logger => silent,
});

class Wire extends AbstractMessageStream {
  private readonly write: Options['write'];
  constructor(options: Options) {
    super({
      direction: options.side === 'phone' ? 'outbound' : 'inbound',
      maxReadBufferLength: 256 * 1024,
      maxWriteBufferLength: 5 * 1024 * 1024,
      maxMessageSize: 65537,
      log: silent,
    });
    this.write = options.write;
  }

  sendData(data: Uint8ArrayList) {
    this.write(data.subarray());
    return { sentBytes: data.byteLength, canSendMore: true };
  }

  sendPause() {}
  sendResume() {}
  sendReset() {}
  async close() {
    this.onTransportClosed();
  }
}

/** One instance per open binary socket. No discovery, early data, muxers or resumption of crypto state. */
export function channel(options: Options) {
  const wire = new Wire(options);
  const controller = new AbortController();
  const phone = options.side === 'phone';
  let frames: ConnectFrames | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let end: ((code: number, reply?: RpcResponse) => void) | undefined;
  let receivedCode: number | undefined;
  const close = () => {
    if (controller.signal.aborted) return;
    clearTimeout(timeout);
    controller.abort();
    frames?.stop();
    wire.onTransportClosed();
    options.close(receivedCode);
  };
  wire.addEventListener('close', close);
  const arm = () => {
    timeout ??= setTimeout(close, 8000);
  };
  if (phone) arm();
  async function handshake() {
    const privateKey = privateKeyFromProtobuf(options.privateKey);
    const remotePeer = peerIdFromString(options.peer);
    const peerId = peerIdFromPublicKey(privateKey.publicKey);
    if (privateKey.type !== 'Ed25519' || remotePeer.type !== 'Ed25519' || peerId.equals(remotePeer))
      return close();
    const protocol = noise({ prologueBytes: new TextEncoder().encode(`${APP_SLUG}-connect/v1`) })({
      privateKey,
      peerId,
      logger: { forComponent: () => silent },
      // This point-to-point channel has no stream multiplexer.
      upgrader: { getStreamMuxers: () => new Map() } as Upgrader,
    });
    const check = { remotePeer, signal: controller.signal, skipStreamMuxerNegotiation: true };
    const result = await (phone ? protocol.secureOutbound(wire, check) : protocol.secureInbound(wire, check));
    if (controller.signal.aborted || !result.remotePeer.equals(remotePeer)) return close();
    clearTimeout(timeout);
    const secure = result.connection;
    secure.addEventListener('close', close);
    frames = new ConnectFrames(
      phone,
      (packet) => {
        if (!secure.send(packet)) close();
      },
      (json) => {
        if (phone) {
          const f = JSON.parse(json);
          if (f.type === 'close') {
            if (Number.isInteger(f.code) && f.code >= 4000 && f.code < 5000) receivedCode = f.code;
            return close();
          }
        }
        options.message(json);
      },
      close,
    );
    if (!phone)
      end = (code, reply) => {
        // Self-unpair may send its final receipt. Discard all other queued data on revocation.
        const last = { type: 'close', code };
        const body = new TextEncoder().encode(JSON.stringify(reply ? [reply, last] : [last]));
        const packet = new Uint8Array(body.length + 5);
        new DataView(packet.buffer).setUint32(0, body.length + 1);
        packet.set(body, 5);
        secure.send(packet);
      };
    secure.addEventListener('message', ({ data }) => {
      try {
        frames?.receive(data.subarray());
      } catch {
        close();
      }
    });
    if (!controller.signal.aborted) options.ready();
  }
  void handshake().catch(close);
  return {
    close,
    end(code: number, reply?: RpcResponse) {
      if (!controller.signal.aborted) {
        frames?.stop();
        try {
          end?.(code, reply);
        } finally {
          close();
        }
      }
    },
    receive(data: Uint8Array) {
      if (controller.signal.aborted) return;
      if (!data.length || data.length > 65537) return close();
      if (!frames) arm();
      try {
        wire.onData(data);
      } catch {
        close();
      }
    },
    send(json: string, snapshot = false) {
      if (!frames) return close();
      frames.send(json, snapshot);
    },
  };
}

export type ConnectChannel = ReturnType<typeof channel>;
