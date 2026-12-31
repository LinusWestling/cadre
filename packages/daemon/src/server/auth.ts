import type { IncomingMessage } from 'node:http';
import type { ClientRole, ConnectAccess, EventTopic } from '@aieditor/shared';

export interface AuthResult {
  role: ClientRole;
  deviceId?: string;
  deviceToken?: string;
}

/** Who is knocking, as far as the daemon can tell (used for rate limits and the device list). */
export interface PeerInfo {
  /** Rate-limit key: socket address plus any forwarded identity (behind a proxy every peer is loopback). */
  key: string;
  /** Trusted adapter metadata. Never read from headers or a hello. */
  connectPeer?: string;
  /** `Tailscale-User-Login` / `Cf-Access-Authenticated-User-Email`, logged only, never trusted alone. */
  identity?: string;
  userAgent?: string;
}

/** A phone sent a valid one-time code; the desktop now compares words (ob-pair step 3). */
export interface PairingAttempt {
  pairingId: string;
  words: string[];
  expiresAt: string;
  /** Resolves with the new device once the desktop confirms, or null (rejected, expired, cancelled). */
  result: Promise<{ deviceId: string; token: string } | null>;
  /** The phone went away before the desktop answered. */
  abandon(): void;
}

/** Device token verification + pairing (W5, modules/remote/devices.ts). */
export interface DeviceAuthority {
  /** Check whether a device that received a signed HTTP link is still paired. */
  has(deviceId: string): boolean;
  verify(token: string, connectPeer?: string): Promise<{ deviceId: string } | null>;
  pair(req: {
    code?: string;
    secret?: string;
    deviceName: string;
    kind: 'installed-app' | 'browser';
    peer: PeerInfo;
  }): Promise<PairingAttempt | null>;
  /** What a Connect phone may do right now. Missing: the least. */
  access?(deviceId: string | undefined): ConnectAccess;
  /** Take back a device whose phone never received its token. */
  revoke?(deviceId: string): Promise<boolean>;
  /** Connection bookkeeping for `devices.list` (lastSeen, connected). */
  connected?(deviceId: string, live: boolean): void;
}

export const noDevices: DeviceAuthority = {
  has: () => false,
  verify: async () => null,
  pair: async () => null,
};

/**
 * Is this request for a loopback name: Electron, `npm run dev`, or a tool on this computer? The remote providers
 * keep the public Host, so anything else came through them.
 */
export const isLoopbackHost = (host: string | undefined): boolean =>
  /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test((host ?? '').toLowerCase());

/**
 * Host header allow-list (DNS-rebinding defence) and Origin check (cross-site WebSocket
 * hijacking defence). A page on any other origin must never reach the daemon, even on loopback.
 */
export class OriginPolicy {
  #hosts = new Set<string>();
  #origins = new Set<string>();

  allowLoopback(port: number): void {
    for (const h of ['127.0.0.1', 'localhost', '[::1]']) {
      this.#hosts.add(`${h}:${port}`);
      this.#origins.add(`http://${h}:${port}`);
    }
  }

  allowOrigin(origin: string): void {
    const u = new URL(origin);
    this.#origins.add(u.origin);
    this.#hosts.add(u.host);
  }

  /** Remote origins come and go with the provider (remote.disable). Loopback stays. */
  removeOrigin(origin: string): void {
    const u = new URL(origin);
    this.#origins.delete(u.origin);
    this.#hosts.delete(u.host);
  }

  hostOk(host: string | undefined): boolean {
    return !!host && this.#hosts.has(host.toLowerCase());
  }

  /** Browsers always send Origin on WebSocket upgrades; a missing Origin is a non-browser client. */
  originOk(origin: string | undefined): boolean {
    if (origin === undefined) return true;
    return this.#origins.has(origin.toLowerCase());
  }
}

/** Forwarded identity headers set by the remote providers in front of the daemon. */
const IDENTITY_HEADERS = ['tailscale-user-login', 'cf-access-authenticated-user-email'] as const;

export function peerInfo(req: IncomingMessage): PeerInfo {
  const h = req.headers;
  let identity: string | undefined;
  for (const name of IDENTITY_HEADERS) {
    const v = h[name];
    if (typeof v === 'string' && v) identity = v.slice(0, 200);
  }
  const fwd = typeof h['x-forwarded-for'] === 'string' ? h['x-forwarded-for'].split(',')[0]?.trim() : '';
  const cf = typeof h['cf-connecting-ip'] === 'string' ? h['cf-connecting-ip'] : '';
  const addr = req.socket.remoteAddress ?? '?';
  const key = [addr, cf || fwd, identity].filter(Boolean).join('|');
  const ua = typeof h['user-agent'] === 'string' ? h['user-agent'].slice(0, 300) : undefined;
  return { key, identity, userAgent: ua };
}

export interface LimiterOptions {
  /** Failures allowed inside `windowMs` before a block. */
  maxFailures: number;
  windowMs: number;
  /** First block length; doubles with each further block, up to `maxBlockMs`. */
  baseBlockMs: number;
  maxBlockMs: number;
  now?: () => number;
}

const DEFAULT_LIMITS: LimiterOptions = {
  maxFailures: 5,
  windowMs: 10 * 60_000,
  baseBlockMs: 30_000,
  maxBlockMs: 30 * 60_000,
};

/**
 * Failed-hello limiter (ARCHITECTURE §4.1 "Brute force"). Keyed per client (`PeerInfo.key`) and
 * also globally for remote peers, because behind `tailscale serve` / `cloudflared` all peers
 * share 127.0.0.1 and forwarded headers can be dropped. A desktop token never passes through here.
 */
export class HelloLimiter {
  #o: LimiterOptions;
  #now: () => number;
  #entries = new Map<string, { fails: number[]; blockedUntil: number; blocks: number }>();

  constructor(opts: Partial<LimiterOptions> = {}) {
    this.#o = { ...DEFAULT_LIMITS, ...opts };
    this.#now = opts.now ?? Date.now;
  }

  /** Milliseconds until `key` may try again, or 0. */
  retryAfter(key: string): number {
    const e = this.#entries.get(key);
    if (!e) return 0;
    return Math.max(0, e.blockedUntil - this.#now());
  }

  failure(key: string): void {
    const now = this.#now();
    const e = this.#entries.get(key) ?? { fails: [], blockedUntil: 0, blocks: 0 };
    e.fails = e.fails.filter((t) => now - t < this.#o.windowMs);
    e.fails.push(now);
    if (e.fails.length >= this.#o.maxFailures) {
      const len = Math.min(this.#o.maxBlockMs, this.#o.baseBlockMs * 2 ** e.blocks);
      e.blockedUntil = now + len;
      e.blocks += 1;
      e.fails = [];
    }
    this.#entries.set(key, e);
    if (this.#entries.size > 5000) this.#prune(now);
  }

  success(key: string): void {
    this.#entries.delete(key);
  }

  #prune(now: number): void {
    for (const [k, e] of this.#entries)
      if (e.blockedUntil < now && e.fails.every((t) => now - t >= this.#o.windowMs)) this.#entries.delete(k);
  }
}

/** What the WS server exposes to the auth layer (set once the server exists). */
export interface DeviceSockets {
  dropDevice(deviceId: string): void;
  connectedDeviceIds(topic?: EventTopic): Set<string>;
}

/**
 * The daemon's auth surface, shared by the HTTP server, the WS server and the remote module.
 * Lives on `DaemonContext.auth`. W5's remote module installs the real `devices` authority.
 */
export class ServerAuth {
  readonly policy = new OriginPolicy();
  /** Per-client limiter. */
  readonly limiter: HelloLimiter;
  /** All non-loopback-direct hellos together (proxied peers can't be told apart reliably). */
  readonly globalLimiter: HelloLimiter;
  devices: DeviceAuthority = noDevices;
  #sockets: DeviceSockets | null = null;

  constructor(opts: { perClient?: Partial<LimiterOptions>; global?: Partial<LimiterOptions> } = {}) {
    this.limiter = new HelloLimiter(opts.perClient);
    this.globalLimiter = new HelloLimiter({ maxFailures: 30, baseBlockMs: 60_000, ...opts.global });
  }

  attachSockets(s: DeviceSockets): void {
    this.#sockets = s;
  }

  /** Close a revoked device's live sockets with 4410 (st-revoke). */
  dropDevice(deviceId: string): void {
    this.#sockets?.dropDevice(deviceId);
  }

  connectedDeviceIds(topic?: EventTopic): Set<string> {
    return this.#sockets?.connectedDeviceIds(topic) ?? new Set();
  }
}
