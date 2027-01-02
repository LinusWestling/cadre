import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  type ConnectChannel,
  connectJoinCredential,
  connectMac,
  connectProtocol,
  connectRequestTravel,
  deriveConnectPairing,
  PROTOCOL_VERSION,
  parseConnectQr,
} from '@aieditor/shared';
import { onTestFinished } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import type { ConnectVault } from '../../src/modules/remote/index.ts';
import { eventually } from './eventually.ts';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');

interface Route {
  id: string;
  join: string;
  confirmed: boolean;
  peer?: string;
  mac?: string;
  phone?: string;
}
interface Account {
  object: string;
  desktop: string;
  recovery: string;
  routes: Route[];
  /** The proof that it got last, and the phones that it lets through. */
  proof?: { n: number; until: number; routes: string[] };
}
interface Seat {
  ws: WebSocket;
  role: 'desktop' | 'phone';
  route: string;
  other?: Seat;
}
export type Reply = { status: number; body?: unknown };

/** The relay's contract on loopback, small enough to misbehave on purpose. Never a deployed service. */
export async function fakeRelay() {
  const accounts = new Map<string, Account>();
  const grants = new Map<string, { role: Seat['role']; route: string }>();
  const seats = new Set<Seat>();
  const requests: string[] = [];
  const state = {
    /** Refuse every request and socket, as if the network were gone. */
    down: false,
    /** Phones get through only with a proof of the account's subscription. */
    account: false,
    /** A phone that was just paired gets through without a place, so that it can be given one. */
    firstHour: true,
    /** Change or delay a reply. Undefined keeps the real one. */
    reply: undefined as
      | ((operation: string, real: Reply) => Reply | undefined | Promise<Reply | undefined>)
      | undefined,
  };
  const end = (route: string) => {
    for (const s of seats) if (s.route === route) s.ws.close();
  };

  function operate(operation: string, bearer: string, body: Record<string, string>): Reply {
    if (operation === 'register') {
      const object = randomBytes(32).toString('hex');
      const [session, recovery] = [secret(), secret()];
      accounts.set(object, { object, desktop: session, recovery, routes: [] });
      return { status: 200, body: { session: `${object}.${session}`, recovery: `${object}.${recovery}` } };
    }
    const [object = '', code = ''] = bearer.split('.');
    const a = accounts.get(object);
    const phone = a?.routes.find((r) => r.phone === code);
    const joining = a?.routes.find((r) => r.join === digest(code) && !r.confirmed);
    const role = !a
      ? null
      : code === a.desktop
        ? 'desktop'
        : code === a.recovery
          ? 'recovery'
          : phone
            ? 'phone'
            : joining
              ? 'join'
              : null;
    const route = a?.routes.find((r) => r.id === body.route);
    if (!a || !role)
      return { status: a && ['grant', 'renew', 'revoke'].includes(operation) && !route ? 410 : 401 };
    if (operation === 'recover') {
      if (role !== 'recovery') return { status: 403 };
      for (const r of a.routes) end(r.id);
      Object.assign(a, { desktop: secret(), recovery: secret(), routes: [] });
      return {
        status: 200,
        body: { session: `${object}.${a.desktop}`, recovery: `${object}.${a.recovery}` },
      };
    }
    if (operation === 'join') {
      if (!joining) return { status: 403 };
      if (joining.peer && joining.peer !== body.peer) return { status: 409 };
      Object.assign(joining, { peer: body.peer, mac: body.mac, phone: secret() });
      return { status: 200, body: { route: joining.id, session: `${object}.${joining.phone}` } };
    }
    if (operation === 'invite') {
      const kept = a.routes.filter((r) => r.confirmed);
      if (kept.length >= 5) return { status: 409 };
      const next = { id: randomUUID(), join: String(body.join), confirmed: false };
      a.routes = [...kept, next];
      return { status: 200, body: { route: next.id, expiresAt: Date.now() + 600_000 } };
    }
    if (operation === 'remove') {
      for (const r of a.routes) end(r.id);
      accounts.delete(object);
      return { status: 200, body: { ok: true } };
    }
    const good = a.proof && a.proof.until > Date.now() ? a.proof : undefined;
    if (operation === 'plan') {
      if (!state.account) return { status: 200, body: { access: 'free' } };
      return {
        status: 200,
        body: good ? { access: 'active', until: good.until } : { access: 'unavailable', needs: 'account' },
      };
    }
    if (operation === 'entitle') {
      const { token, routes } = body as unknown as { token: string; routes: string[] };
      const { n, exp, phones } = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString());
      if (a.proof && n < a.proof.n) return { status: 403 };
      if (routes.length > phones || !routes.every((id) => a.routes.some((r) => r.id === id && r.confirmed)))
        return { status: 400 };
      a.proof = { n, until: exp * 1000, routes };
      return { status: 200, body: { until: exp * 1000, phones } };
    }
    if (operation === 'checkout') return { status: 200, body: { url: `https://pay.rev.cat/x/${object}` } };
    if (!route) return { status: 410 };
    if (operation === 'revoke') {
      a.routes = a.routes.filter((r) => r !== route);
      end(route.id);
      return { status: 200, body: { ok: true } };
    }
    if (operation === 'route')
      return { status: 200, body: route.peer ? { peer: route.peer, mac: route.mac } : {} };
    if (operation === 'confirm') {
      route.confirmed = true;
      return { status: 200, body: { ok: true } };
    }
    if (!route.confirmed) return { status: 409 };
    if (state.account && !(good && (state.firstHour || good.routes.includes(route.id))))
      return { status: 402 };
    if (operation === 'renew') return { status: 200, body: { expiresAt: Date.now() + 3_600_000 } };
    const grant = `${object}.${secret()}`;
    grants.set(grant, { role: role === 'phone' ? 'phone' : 'desktop', route: route.id });
    return { status: 200, body: { grant, expiresAt: Date.now() + 120_000, lifetime: 3_600_000 } };
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (state.down) return void req.socket.destroy();
    let text = '';
    for await (const part of req) text += part;
    const operation = String(req.url).replace('/v2/', '');
    requests.push(operation);
    const bearer = (req.headers.authorization ?? '').replace('Bearer ', '');
    const real = operate(operation, bearer, JSON.parse(text));
    const { status, body } = (await state.reply?.(operation, real)) ?? real;
    if (state.down) return void req.socket.destroy();
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body ?? {}));
  }

  const server = createServer((req, res) => void handle(req, res).catch(() => res.destroy()));
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const token = (req.headers.authorization ?? '').replace('Bearer ', '');
    const lease = grants.get(token);
    grants.delete(token);
    const refuse = (status: number) => void socket.end(`HTTP/1.1 ${status} No\r\n\r\n`);
    if (state.down) return void socket.destroy();
    if (!lease) return refuse(403);
    const same = [...seats].filter((s) => s.route === lease.route);
    if (same.some((s) => s.role === lease.role)) for (const s of same) s.ws.close();
    const waiting = same.find((s) => s.role === 'desktop' && !s.other);
    if (lease.role === 'phone' && !waiting) return refuse(409);
    wss.handleUpgrade(req, socket, head, (ws) => {
      const seat: Seat = { ws, ...lease };
      seats.add(seat);
      if (lease.role === 'phone' && waiting) {
        seat.other = waiting;
        waiting.other = seat;
      }
      ws.on('message', (data, binary) => {
        if (!binary) ws.send(String(data) === 'ping' ? 'pong' : 'unexpected');
        else if (seat.other) seat.other.ws.send(data);
        else ws.close();
      });
      ws.on('close', () => {
        seats.delete(seat);
        seat.other?.ws.close();
      });
      ws.on('error', () => {});
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  onTestFinished(async () => {
    for (const s of seats) s.ws.terminate();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return {
    origin,
    state,
    requests,
    accounts,
    count: (operation: string) => requests.filter((r) => r === operation).length,
    routes: () => [...accounts.values()].flatMap((a) => a.routes),
    sockets: (role: Seat['role']) => [...seats].filter((s) => s.role === role).length,
    /** Break a connection without a word, as a lost network does. */
    cut: () => {
      for (const s of seats) s.ws.terminate();
    },
  };
}
export type FakeRelay = Awaited<ReturnType<typeof fakeRelay>>;

export interface Frame {
  type: string;
  id?: number;
  topic?: string;
  seq?: number;
  ok?: boolean;
  // biome-ignore lint/suspicious/noExplicitAny: a test reads whatever the daemon sent
  [key: string]: any;
}

/** A phone that follows the contract: scan, join, dial, say hello. */
export async function testPhone(relay: FakeRelay, qr: string) {
  const { channel, generateIdentity } = await connectProtocol();
  const identity = await generateIdentity();
  const scanned = parseConnectQr(qr);
  if (!scanned) throw new Error('not a Connect QR');
  const { join, pin, code } = await deriveConnectPairing(scanned.secret);
  const mac = await connectMac(pin, scanned.object, scanned.desktop, identity.id);
  const post = async (operation: string, bearer: string, body: object) => {
    const response = await fetch(`${relay.origin}/v2/${operation}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, string> };
  };
  const frames: Frame[] = [];
  const closes: unknown[][] = [];
  let route = '';
  let session = '';
  let token = '';
  let open: ConnectChannel | undefined;
  let socket: WebSocket | undefined;
  let id = 0;

  const phone = {
    identity,
    frames,
    closes,
    code,
    get deviceId() {
      return String(frames.find((f) => f.type === 'welcome')?.deviceId ?? '');
    },
    join: (over: { peer?: string; mac?: string } = {}) =>
      post('join', connectJoinCredential(scanned.object, join), { peer: identity.id, mac, ...over }).then(
        (reply) => {
          route = reply.body.route ?? route;
          session = reply.body.session ?? session;
          return reply;
        },
      ),
    /** One dial, repeated while the desktop's own socket is not there yet. */
    async dial() {
      await eventually(
        async () => {
          const { status, body } = await post('grant', session, { route });
          if (status === 410 || status === 401) throw new Error(`grant ${status}`);
          if (status !== 200) return false;
          return new Promise<boolean>((resolve) => {
            const ws = new WebSocket(`${relay.origin.replace('http', 'ws')}/v2/socket`, {
              headers: { authorization: `Bearer ${body.grant}` },
            });
            ws.on('error', () => resolve(false));
            ws.on('open', () => {
              socket = ws;
              const c = channel({
                side: 'phone',
                privateKey: identity.privateKey,
                peer: scanned.desktop,
                write: (data) => ws.send(data),
                ready() {
                  open = c;
                  resolve(true);
                },
                message: (json) => {
                  const frame = JSON.parse(json) as Frame;
                  if (frame.deviceToken) token = frame.deviceToken;
                  frames.push(frame);
                },
                close: (...args) => {
                  if (open === c) open = undefined;
                  closes.push(args);
                  ws.close();
                  resolve(false);
                },
              });
              ws.on('message', (data) => c.receive(data as Buffer));
              ws.on('close', () => c.close());
            });
          });
        },
        { timeoutMs: 8000, what: 'a phone connection' },
      );
      open?.send(
        JSON.stringify({
          type: 'hello',
          protocol: PROTOCOL_VERSION,
          ...(token ? { token } : { pairing: { code, deviceName: 'Test phone', kind: 'installed-app' } }),
        }),
      );
    },
    send(method: string, params: object = {}) {
      const n = ++id;
      open?.send(
        JSON.stringify({ type: 'req', id: n, method, params }),
        connectRequestTravel(method, params),
      );
      return n;
    },
    answer: (n: number) => eventually(() => frames.find((f) => f.type === 'res' && f.id === n)),
    call: (method: string, params: object = {}) => phone.answer(phone.send(method, params)),
    next: (type: string, after = 0) =>
      eventually(() => frames.slice(after).find((f) => f.type === type), { what: `a ${type} frame` }),
    connected: () => !!open,
    leave: () => socket?.terminate(),
  };
  onTestFinished(() => {
    open?.close();
    socket?.terminate();
  });
  return phone;
}

/** Sealed storage without Electron. `locked` fails like a computer without a password store. */
export function memoryVault(initial: string | null = null) {
  const vault = {
    saved: initial,
    locked: false,
    failWrites: false,
    check: async () => {
      if (vault.locked) throw new Error('locked');
    },
    read: async () => {
      if (vault.locked && vault.saved !== null) throw new Error('locked');
      return vault.saved;
    },
    write: async (value: string | null) => {
      if (vault.locked || vault.failWrites) throw new Error('disk path and system detail');
      vault.saved = value;
    },
  };
  return vault satisfies ConnectVault;
}
