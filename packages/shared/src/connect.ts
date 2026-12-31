import { generateKeyPair, privateKeyFromProtobuf, privateKeyToProtobuf } from '@libp2p/crypto/keys';
import type { Logger, Upgrader } from '@libp2p/interface';
import { noise } from '@libp2p/noise';
import { peerIdFromPublicKey, peerIdFromString } from '@libp2p/peer-id';
import { AbstractMessageStream } from '@libp2p/utils';
import type { Uint8ArrayList } from 'uint8arraylist';
import { APP_SLUG } from './app.ts';
import type { ConnectTravel } from './connectContent.ts';
import { CONNECT_MESSAGE_MAX, ConnectFrames } from './connectFrames.ts';
import { ConnectPacer } from './connectPace.ts';
import type { RpcResponse } from './protocol.ts';

export * from './connectPairing.ts';
export { CONNECT_MESSAGE_MAX, ConnectPacer };

export interface ConnectIdentity {
  privateKey: Uint8Array;
  /** Provisioned out of band. Never learn this from the relay. */
  peer: string;
}

export async function generateIdentity() {
  const key = await generateKeyPair('Ed25519');
  return { privateKey: privateKeyToProtobuf(key), id: peerIdFromPublicKey(key.publicKey).toString() };
}

/** Validate sealed endpoint identities before installing a trusted host. */
export function identityId(privateKey: Uint8Array) {
  const key = privateKeyFromProtobuf(privateKey);
  if (key.type !== 'Ed25519') throw new Error('Invalid Connect identity');
  return peerIdFromPublicKey(key.publicKey).toString();
}

export function validPin(peer: string) {
  try {
    const id = peerIdFromString(peer);
    return id.type === 'Ed25519' && id.toString() === peer;
  } catch {
    return false;
  }
}

interface Options extends ConnectIdentity {
  side: 'phone' | 'desktop';
  /** Synchronously accept a bounded binary message or throw to disconnect. */
  write(data: Uint8Array): void;
  /** Optional completion of writes accepted by the transport. The next message waits for it. */
  drain?(): Promise<void> | undefined;
  /** One per route and direction, kept across redials. */
  pacer?: ConnectPacer;
  ready(): void;
  message(json: string): void;
  close(authenticatedCode?: number, reason?: string): void;
}

const FINAL_DRAIN_MS = 250;
/** What one Noise message carries. Each becomes one socket message, 18 bytes longer. */
const NOISE_TEXT = 65519;
const NOISE_OVERHEAD = 18;

const noop = () => {};
const silent: Logger = Object.assign(noop, {
  trace: noop,
  error: noop,
  enabled: false,
  newScope: (): Logger => silent,
});

class Wire extends AbstractMessageStream {
  private readonly write: Options['write'];
  private readonly pacer: ConnectPacer;
  constructor(options: Options, pacer: ConnectPacer) {
    super({
      direction: options.side === 'phone' ? 'outbound' : 'inbound',
      maxReadBufferLength: 256 * 1024,
      maxWriteBufferLength: 256 * 1024,
      maxMessageSize: 65537,
      log: silent,
    });
    this.write = options.write;
    this.pacer = pacer;
  }

  sendData(data: Uint8ArrayList) {
    this.pacer.charge(data.byteLength);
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
  const pacer = options.pacer ?? new ConnectPacer();
  const wire = new Wire(options, pacer);
  const controller = new AbortController();
  const phone = options.side === 'phone';
  let frames: ConnectFrames | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let ending = false;
  let receivedCode: number | undefined;
  let receivedReason: string | undefined;
  const close = () => {
    if (controller.signal.aborted) return;
    clearTimeout(timeout);
    controller.abort();
    frames?.stop();
    wire.onTransportClosed();
    if (receivedReason === undefined) options.close(receivedCode);
    else options.close(receivedCode, receivedReason);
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
    const protocol = noise({ prologueBytes: new TextEncoder().encode(`${APP_SLUG}-connect/v2`) })({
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
    // One Noise message at a time keeps a large packet from blocking the process or outrunning the relay.
    const send = async (packet: Uint8Array) => {
      for (let i = 0; i < packet.length; i += NOISE_TEXT) {
        const part = packet.subarray(i, i + NOISE_TEXT);
        await pacer.ready(part.length + NOISE_OVERHEAD);
        if (controller.signal.aborted) return;
        if (!secure.send(part)) throw new Error('Connect stream backpressure');
        await options.drain?.();
      }
    };
    frames = new ConnectFrames(
      phone,
      send,
      (json) => {
        if (phone && json.startsWith('{"type":"close"')) {
          const { code, reason } = JSON.parse(json);
          if (Number.isInteger(code) && code >= 4000 && code < 5000) {
            receivedCode = code;
            if (typeof reason === 'string') receivedReason = reason;
          }
          return close();
        }
        options.message(json);
      },
      close,
    );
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
    /** Desktop: an authenticated end. A self-unpair receipt may precede it in the same packet. */
    end(code: number, reply?: RpcResponse, reason?: string) {
      if (ending || controller.signal.aborted) return;
      ending = true;
      if (!frames || phone) return close();
      const last = [...(reply ? [reply] : []), { type: 'close', code, reason }];
      timeout = setTimeout(close, FINAL_DRAIN_MS);
      void frames.finish(last.map((frame) => JSON.stringify(frame))).then(close, close);
    },
    receive(data: Uint8Array) {
      if (ending || controller.signal.aborted) return;
      if (!data.length || data.length > 65537) return close();
      if (!frames) arm();
      try {
        wire.onData(data);
      } catch {
        close();
      }
    },
    /** False: this frame is too large, or too much bulk already waits. The channel stays open. */
    send(json: string, travel?: ConnectTravel): boolean {
      if (frames) return frames.send(json, travel);
      close();
      return false;
    },
  };
}

export type ConnectChannel = ReturnType<typeof channel>;
