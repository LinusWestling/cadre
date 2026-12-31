import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  type AppInfo,
  CLOSE,
  type ClientRole,
  type ConnectAccess,
  type ConnectScope,
  connectorSummary,
  connectReplyTravel,
  DESKTOP_ONLY_TOPICS,
  type EventTopic,
  HELLO_TIMEOUT_MS,
  isConnectTopic,
  PROTOCOL_VERSION,
  type RpcError,
  type RpcResponse,
  type ServerFrame,
  WS_PATH,
} from '@aieditor/shared';
import { type WebSocket, WebSocketServer } from 'ws';
import { connectItem, fitsConnectMessage } from '../core/connectPolicy.ts';
import type { EventBus } from '../core/events.ts';
import type { Logger } from '../core/log.ts';
import type { Router } from '../core/router.ts';
import { secretEquals } from '../core/signing.ts';
import { isLoopbackHost, type PeerInfo, peerInfo, type ServerAuth } from './auth.ts';
import { ConnectSocket } from './connect.ts';
import { EventQueue, eventJson, type OutEvent } from './eventQueue.ts';

const MAX_FRAME = 4 * 1024 * 1024;
/** Every client is pinged this often; one that did not answer the previous ping is dropped. */
export const WS_PING_MS = 25_000;
/** A client this far behind on events (a frozen phone behind a proxy that still accepts bytes) is dropped. */
export const MAX_BUFFERED = 8 * 1024 * 1024;

interface Client {
  id: string;
  ws: WebSocket | ConnectSocket;
  role: ClientRole;
  deviceId?: string;
  topics: Set<string>;
  /** Send `session.item` and `toolcall.updated` of these sessions only; null: of every session. */
  sessions: Set<string> | null;
  /** Phones only: holds back streaming updates. Flushed before anything else is sent. */
  queue?: EventQueue;
  /** Answered the last ping. */
  alive: boolean;
  unpairing?: boolean;
  revoked?: boolean;
  connect?: AbortController;
  /** Connect only: what this caller may do right now. Absent means limited. */
  connectScope?: () => ConnectScope;
}

/** Another socket can keep a phone connected after it stops receiving a question topic. */
function droppedQuestions(previous: Set<string>, next?: Set<string>): boolean {
  return ['permission.requested', 'native.attention'].some(
    (topic) => (previous.has(topic) || previous.has('*')) && !next?.has(topic) && !next?.has('*'),
  );
}

/** The session an event of a filtered topic belongs to; null for the topics every client gets in full. */
function filteredSession(e: OutEvent): string | null {
  return e.topic === 'session.item' || e.topic === 'toolcall.updated' ? e.data.sessionId : null;
}

/** At most 64 strings from a client's list. */
function strings(list: unknown[]): string[] {
  return list.slice(0, 64).filter((v): v is string => typeof v === 'string');
}

interface Conn {
  ws: WebSocket | ConnectSocket;
  peer: PeerInfo;
  /** Host header was a loopback address (not reached through a remote provider). */
  loopback: boolean;
  /** Set while a pairing waits for the desktop; called if the phone goes away. */
  abandon?: () => void;
}

export interface WsDeps {
  router: Router;
  bus: EventBus;
  log: Logger;
  auth: ServerAuth;
  desktopToken: string;
  appInfo: (role: ClientRole, connect?: ConnectAccess) => AppInfo;
  /** Tests: the ping interval (default 25 s). */
  pingMs?: number;
}

/** The single authenticated WebSocket endpoint, shared by desktop and phone (D8). */
export class WsServer {
  #wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
  #clients = new Set<Client>();
  #deps: WsDeps;
  #pings: NodeJS.Timeout;

  constructor(deps: WsDeps) {
    this.#deps = deps;
    // A phone that sleeps or changes network sends no close, and a proxy (Tailscale Serve, cloudflared)
    // keeps its side open: without this the dead client stays, and every event is buffered for it.
    this.#pings = setInterval(() => this.#pingAll(), deps.pingMs ?? WS_PING_MS);
    this.#pings.unref();
    deps.bus.onAny((topic, data, seq) => this.#broadcast({ topic, data, seq } as OutEvent));
    deps.auth.attachSockets({
      dropDevice: (id) => this.dropDevice(id),
      // A background token upload or lock-screen answer has no session subscription.
      connectedDeviceIds: (topic) =>
        new Set(
          [...this.#clients].flatMap((c) =>
            c.deviceId && (!topic || c.topics.has(topic) || c.topics.has('*')) ? [c.deviceId] : [],
          ),
        ),
    });
  }

  get clientCount(): number {
    return this.#clients.size;
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const { auth, log } = this.#deps;
    const url = new URL(req.url ?? '/', 'http://x');
    if (
      url.pathname !== WS_PATH ||
      !auth.policy.hostOk(req.headers.host) ||
      !auth.policy.originOk(req.headers.origin)
    ) {
      log.warn('rejected websocket upgrade', { path: url.pathname, origin: req.headers.origin ?? null });
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const conn = {
      peer: peerInfo(req),
      loopback: isLoopbackHost(req.headers.host),
    };
    this.#wss.handleUpgrade(req, socket, head, (ws) => this.#onConnection({ ws, ...conn }));
  }

  /** A verified outbound Noise channel can never acquire loopback authority. */
  connect(ws: ConnectSocket): void {
    this.#onConnection({ ws, loopback: false, peer: { key: `connect ${ws.peer}`, connectPeer: ws.peer } });
  }

  #onConnection(conn: Conn): void {
    const { ws } = conn;
    const timer = setTimeout(() => ws.close(CLOSE.unauthorized, 'hello timeout'), HELLO_TIMEOUT_MS);
    let client: Client | null = null;
    let helloSeen = false;
    const parts: string[] = [];
    let bytes = 0;
    let inflight = 0;
    const connect = ws instanceof ConnectSocket ? new AbortController() : undefined;
    ws.on('error', () => this.#deps.log.warn('WebSocket transport error', { role: client?.role }));
    ws.on('message', async (raw, isBinary) => {
      if (ws.readyState !== ws.OPEN || client?.revoked) return;
      if (isBinary) return ws.close(CLOSE.protocol, 'binary frames not supported');
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString());
        if (!msg || typeof msg !== 'object') throw new Error();
        if (client && (msg.type === 'part' || parts.length)) {
          if (
            client.role !== 'device' ||
            msg.type !== 'part' ||
            typeof msg.data !== 'string' ||
            typeof msg.more !== 'boolean' ||
            parts.length >= 32
          )
            return ws.close(CLOSE.protocol, 'invalid request part');
          bytes += Buffer.byteLength(msg.data);
          if (bytes > MAX_FRAME) return ws.close(CLOSE.protocol, 'request too large');
          parts.push(msg.data);
          if (msg.more) return;
          msg = JSON.parse(parts.join(''));
          parts.length = 0;
          bytes = 0;
          if (msg?.type !== 'req') return ws.close(CLOSE.protocol, 'expected request');
        }
      } catch {
        return ws.close(CLOSE.protocol, 'bad json');
      }
      if (!client) {
        if (helloSeen) return; // frames sent while a pairing waits are ignored
        helloSeen = true;
        clearTimeout(timer);
        const hello = await this.#hello(conn, msg).catch(() => {
          this.#deps.log.warn('a hello could not be handled', { peer: conn.peer.key });
          return ws.close(CLOSE.protocol, 'bad hello');
        });
        if (!hello || ws.readyState !== ws.OPEN) return;
        const { client: joined, deviceToken } = hello;
        const { role, deviceId } = joined;
        // A second socket can unpair this device while verification or confirmation awaits.
        // Recheck, register and welcome in the same turn so revocation cannot miss a late join.
        if (role === 'device' && (!deviceId || !this.#deps.auth.devices.has(deviceId)))
          return ws.close(CLOSE.revoked);
        client = joined;
        if (connect) {
          joined.connect = connect;
          // Read per request, not once: either side can change the access while this socket stays open.
          joined.connectScope = () => this.#deps.auth.devices.access?.(joined.deviceId).access ?? 'limited';
        }
        this.#clients.add(joined);
        ws.on('pong', () => {
          joined.alive = true;
        });
        this.#send(ws, {
          type: 'welcome',
          protocol: PROTOCOL_VERSION,
          role,
          app: this.#deps.appInfo(role, connect ? this.#deps.auth.devices.access?.(deviceId) : undefined),
          ...(role === 'device' ? { requestParts: true } : {}),
          ...(deviceId ? { deviceId } : {}),
          ...(deviceToken ? { deviceToken } : {}),
        });
        if (deviceId) this.#deps.auth.devices.connected?.(deviceId, true);
        return;
      }
      if (connect) {
        client.alive = true;
        if (!client.deviceId || !this.#deps.auth.devices.has(client.deviceId)) return ws.close(CLOSE.revoked);
        if (!Number.isSafeInteger(msg.id)) return ws.close(CLOSE.protocol);
        // Closing would lose the answers to all of them, and the phone would ask again.
        if (inflight >= 32)
          return this.#send(ws, {
            type: 'res',
            id: msg.id as number,
            ok: false,
            error: { code: 'rate_limited', message: 'Too many requests at once. Try again in a moment.' },
          });
      }
      if (msg.type !== 'req' || typeof msg.id !== 'number' || typeof msg.method !== 'string') return;
      if (msg.method === 'events.subscribe') {
        const { topics, sessions } = (msg.params ?? {}) as { topics?: unknown; sessions?: unknown };
        if (Array.isArray(topics)) {
          const role = client.role;
          const previous = client.topics;
          const scope = client.connectScope?.() ?? 'limited';
          client.topics = new Set(
            strings(topics).filter(
              (t) =>
                role === 'desktop' ||
                (!DESKTOP_ONLY_TOPICS.has(t as EventTopic) &&
                  (!connect || isConnectTopic(t as EventTopic, scope))),
            ),
          );
          // Limited access must name its sessions. Full access may follow every session like a direct device.
          client.sessions = Array.isArray(sessions)
            ? new Set(strings(sessions))
            : connect && scope === 'limited'
              ? new Set()
              : null;
          if (client.deviceId && droppedQuestions(previous, client.topics))
            this.#deps.auth.devices.connected?.(client.deviceId, true);
        }
        return this.#respond(client, {
          type: 'res',
          id: msg.id,
          ok: true,
          result: { topics: [...client.topics] },
        });
      }
      const self = msg.method === 'devices.unpairSelf' && !!client.deviceId;
      if (self) client.unpairing = true;
      inflight++;
      const out = await this.#deps.router.dispatch(msg.method, msg.params, {
        role: client.role,
        clientId: client.id,
        deviceId: client.deviceId,
        ...(connect ? { connect: connect.signal } : {}),
        ...(client.connectScope ? { connectScope: client.connectScope } : {}),
      });
      inflight--;
      if (self) client.unpairing = false;
      if (ws.readyState !== ws.OPEN || (client.revoked && !self)) return;
      const reply: RpcResponse = { type: 'res', id: msg.id, ...out };
      if (client.revoked && ws instanceof ConnectSocket) return ws.endWithReply(CLOSE.revoked, reply);
      this.#respond(client, reply, msg.method);
      if (client.revoked) ws.close(CLOSE.revoked, 'revoked');
    });
    ws.on('close', () => {
      clearTimeout(timer);
      connect?.abort();
      conn.abandon?.();
      if (!client) return;
      client.queue?.stop();
      this.#clients.delete(client);
      const id = client.deviceId;
      if (!id) return;
      const live = [...this.#clients].some((c) => c.deviceId === id);
      if (!live || droppedQuestions(client.topics)) this.#deps.auth.devices.connected?.(id, live);
    });
  }

  async #hello(conn: Conn, msg: Record<string, unknown>) {
    const { ws, peer } = conn;
    const { desktopToken, auth, appInfo, log } = this.#deps;
    if (msg.type !== 'hello' || msg.protocol !== PROTOCOL_VERSION) {
      ws.close(CLOSE.protocol, 'expected hello');
      return null;
    }
    const token = typeof msg.token === 'string' ? msg.token.slice(0, 512) : '';
    let role: ClientRole | null = null;
    let deviceId: string | undefined;
    let deviceToken: string | undefined;

    const refuse = (code: number, reason: string): null => {
      ws.close(code, reason);
      return null;
    };
    const blocked = () =>
      Math.max(auth.limiter.retryAfter(peer.key), auth.globalLimiter.retryAfter('remote'));

    if (token) {
      // The desktop token is only valid from the loopback origin, never through a remote provider.
      if (conn.loopback && secretEquals(token, desktopToken)) role = 'desktop';
      else {
        const d = await auth.devices.verify(token, peer.connectPeer);
        if (d) {
          role = 'device';
          deviceId = d.deviceId;
          auth.limiter.success(peer.key);
        } else {
          auth.limiter.failure(peer.key);
          log.warn('hello with an unknown token', { peer: peer.key, identity: peer.identity ?? null });
          const ms = blocked();
          return ms
            ? refuse(CLOSE.rateLimited, `retry in ${Math.ceil(ms / 1000)}s`)
            : refuse(CLOSE.unauthorized, 'unauthorized');
        }
      }
    } else if (msg.pairing && typeof msg.pairing === 'object') {
      const ms = blocked();
      if (ms) return refuse(CLOSE.rateLimited, `retry in ${Math.ceil(ms / 1000)}s`);
      const p = msg.pairing as Record<string, unknown>;
      const attempt = await auth.devices.pair({
        ...(typeof p.secret === 'string'
          ? { secret: p.secret.slice(0, 64) }
          : { code: typeof p.code === 'string' ? p.code.slice(0, 32) : '' }),
        deviceName:
          (typeof p.deviceName === 'string' ? p.deviceName : '')
            .replace(/[\p{C}]/gu, '')
            .trim()
            .slice(0, 60) || 'Phone',
        kind: p.kind === 'browser' ? 'browser' : 'installed-app',
        peer,
      });
      if (!attempt) {
        auth.limiter.failure(peer.key);
        auth.globalLimiter.failure('remote');
        log.warn('pairing with a wrong or expired code', { peer: peer.key, identity: peer.identity ?? null });
        return refuse(CLOSE.unauthorized, 'wrong or expired code');
      }
      if (ws.readyState !== ws.OPEN) {
        attempt.abandon();
        return null;
      }
      conn.abandon = attempt.abandon;
      this.#send(ws, {
        type: 'pairing',
        pairingId: attempt.pairingId,
        words: attempt.words,
        expiresAt: attempt.expiresAt,
        hostname: appInfo('device').hostname,
      });
      const paired = await attempt.result;
      conn.abandon = undefined;
      if (ws.readyState !== ws.OPEN) {
        // Its token can never reach it now. The device would only take up a place.
        if (paired) await auth.devices.revoke?.(paired.deviceId);
        return null;
      }
      if (!paired) return refuse(CLOSE.forbidden, 'pairing not confirmed on the computer');
      auth.limiter.success(peer.key);
      role = 'device';
      deviceId = paired.deviceId;
      deviceToken = paired.token;
    }
    if (!role) return refuse(CLOSE.unauthorized, 'unauthorized');
    const client: Client = {
      id: randomUUID(),
      ws,
      role,
      deviceId,
      topics: new Set(),
      sessions: null,
      alive: true,
    };
    if (role === 'device')
      client.queue = new EventQueue(
        (e) => this.#sendEvent(client, e),
        ws instanceof ConnectSocket ? 64 : undefined,
      );
    return { client, deviceToken };
  }

  #broadcast(e: OutEvent): void {
    const { topic } = e;
    const sessionId = filteredSession(e);
    for (const c of this.#clients) {
      if (c.role !== 'desktop' && DESKTOP_ONLY_TOPICS.has(topic)) continue;
      if (!c.topics.has(topic) && !c.topics.has('*')) continue;
      if (sessionId !== null && c.sessions && !c.sessions.has(sessionId)) continue;
      if (c.queue) {
        c.queue.push(
          e.topic === 'connectors.changed'
            ? { topic: e.topic, seq: e.seq, data: e.data.map(connectorSummary) }
            : e,
        );
      } else this.#sendEvent(c, e);
    }
  }

  #sendEvent(c: Client, e: OutEvent): void {
    if (c.ws.readyState !== c.ws.OPEN) return;
    if (c.ws.bufferedAmount > MAX_BUFFERED) {
      this.#deps.log.warn('dropped a client that stopped reading', { role: c.role });
      c.ws.terminate();
      return;
    }
    const json = eventJson(e);
    if (c.ws instanceof ConnectSocket) {
      // Both the subscription and the access can change while an event is queued.
      const scope = c.connectScope?.() ?? 'limited';
      if (c.connect?.signal.aborted || !isConnectTopic(e.topic, scope)) return;
      const full = scope === 'full';
      const id = filteredSession(e);
      if (!c.topics.has(e.topic) && !(full && c.topics.has('*'))) return;
      if (id !== null && !(c.sessions?.has(id) ?? full)) return;
      if (e.topic === 'session.item') {
        const item = connectItem(e.data.item, Buffer.byteLength(json));
        if (item !== e.data.item) {
          c.ws.send(eventJson({ topic: e.topic, seq: e.seq, data: { ...e.data, item } }));
          return;
        }
      }
    }
    c.ws.send(json);
  }

  /** Answer a request, after the events that came before the answer. */
  #respond(c: Client, frame: RpcResponse, method = '') {
    c.queue?.flush();
    if (!(c.ws instanceof ConnectSocket)) return this.#send(c.ws, frame);
    const json = JSON.stringify(frame);
    if (c.ws.send(json, frame.ok ? connectReplyTravel(method, frame.result) : undefined)) return;
    if (c.ws.readyState !== c.ws.OPEN) return;
    // The phone still gets an answer, and the connection its other traffic.
    const error: RpcError = fitsConnectMessage(json)
      ? { code: 'rate_limited', message: 'Other files are still on their way. Try again in a moment.' }
      : { code: 'unsupported', message: 'This is too large for the phone. Open it on the computer.' };
    this.#send(c.ws, { type: 'res', id: frame.id, ok: false, error });
  }

  #pingAll(): void {
    for (const c of this.#clients) {
      if (!c.alive) {
        this.#deps.log.info('dropped a client that stopped answering', { role: c.role });
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      // The phone's existing encrypted app.info heartbeat is the liveness proof on Connect.
      if (!(c.ws instanceof ConnectSocket) && c.ws.readyState === c.ws.OPEN) c.ws.ping();
    }
  }

  #send(ws: WebSocket | ConnectSocket, frame: ServerFrame): void {
    ws.send(JSON.stringify(frame));
  }

  /** Close a revoked device's connections at once (st-revoke). */
  dropDevice(deviceId: string): void {
    for (const c of this.#clients) {
      if (c.deviceId !== deviceId) continue;
      c.revoked = true;
      c.connect?.abort();
      c.queue?.stop();
      // Only the initiating socket stays open, solely for the durable removal result.
      if (!c.unpairing) c.ws.close(CLOSE.revoked, 'revoked');
    }
  }

  close(): void {
    clearInterval(this.#pings);
    for (const c of this.#clients) {
      c.queue?.stop();
      c.ws.close(1001, 'shutting down');
    }
    this.#wss.close();
  }
}
