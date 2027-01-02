import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import {
  APP_SLUG,
  type ConnectAccess,
  type NotificationPreferences,
  notificationPreferencesSchema,
  PAIRING_QR,
  type PairedDevice,
  type PairingInvitation,
  type PendingPairing,
} from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import type { EventBus } from '../../core/events.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import type { Logger } from '../../core/log.ts';
import { secretEquals } from '../../core/signing.ts';
import type { DeviceAuthority, PairingAttempt, PeerInfo } from '../../server/auth.ts';
import { wordsFor } from './words.ts';

/** ARCHITECTURE §4.1: about 8 characters, 5 minutes, single use, at most 5 failed attempts per code. */
/** Lock Screen activities remembered for one phone. */
const MAX_ACTIVITIES = 64;

export const PAIRING = {
  codeDigits: 8,
  codeTtlMs: 5 * 60_000,
  maxFailuresPerCode: 5,
  /** How long the desktop has to compare words once a phone entered the code. */
  confirmTtlMs: 3 * 60_000,
} as const;

export interface NativePushRegistration {
  deviceToken: string;
  capability: string;
  /** Separate value exchanged over the authenticated device connection; base64url, 32 bytes. */
  encryptionKey: string;
  environment: 'production' | 'sandbox';
  summary?: boolean;
  pushToStartToken?: string;
  /** Session/activity key → ActivityKit update token. */
  activities: Record<string, string>;
  createdAt: string;
}

export interface StoredDevice {
  id: string;
  name: string;
  kind: 'installed-app' | 'browser';
  /** SHA-256 of the device token, hex. The token itself is never stored. */
  tokenHash: string;
  /** If present this token is never valid over a self-managed socket. */
  connectPeer?: string;
  /** Connect phones only. Missing means full access that the phone may change. */
  connectAccess?: ConnectAccess;
  /** What the phone's app calls itself everywhere, and what it runs on. Older apps have never said it. */
  installation?: { value: string; system: 'ios' | 'android' };
  createdAt: string;
  lastSeenAt?: string;
  /** Forwarded identity at pairing time (Tailscale login / Access email), for display only. */
  identity?: string;
  notificationsAllowed?: boolean;
  notificationPreferences?: NotificationPreferences;
  nativePush?: NativePushRegistration;
}

interface DevicesFile {
  version: 1;
  devices: StoredDevice[];
}

interface ActiveCode {
  code: string;
  /** From a QR. Otherwise digits, typed or derived from the Connect QR. */
  secret?: boolean;
  expiresAt: number;
  failures: number;
}

interface Pending {
  info: PendingPairing;
  registering?: StoredDevice;
  connectPeer?: string;
  identity?: string;
  timer: NodeJS.Timeout;
  resolve: (v: { deviceId: string; token: string } | null) => void;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export interface DeviceAuthorityDeps {
  dataDir: string;
  bus: EventBus;
  log: Logger;
  /** Close a device's live sockets with 4410. */
  dropDevice: (id: string) => void;
  connectedDeviceIds: () => Set<string>;
  /** Where a phone reaches this computer: the remote app origin when on, else loopback. */
  address: () => string;
  now?: () => number;
}

/**
 * Pairing codes, device tokens (hash at rest in `<dataDir>/devices.json`, mode 0600, atomic
 * writes), revoke, and each device's native push registration. Implements the WS hello's DeviceAuthority.
 */
export class Devices implements DeviceAuthority {
  #revoking = new Set<string>();
  #permissionWrites = new Set<string>();
  #summaryWrites = new Map<string, Promise<void>>();
  #file: string;
  #deps: DeviceAuthorityDeps;
  #now: () => number;
  #devices: StoredDevice[] = [];
  /** The open invitation for a self-managed phone: a QR's secret or a typed code. */
  #code: ActiveCode | null = null;
  /** The code of the open Connect QR, and the only peer that may use it. */
  #connectCode: (ActiveCode & { peer: string }) | null = null;
  #pending = new Map<string, Pending>();
  #write: Promise<void> = Promise.resolve();
  #closed = false;
  #removals = new Set<Promise<void>>();

  constructor(deps: DeviceAuthorityDeps) {
    this.#deps = deps;
    this.#file = path.join(deps.dataDir, 'devices.json');
    this.#now = deps.now ?? Date.now;
  }

  async load(): Promise<void> {
    const f = await readJson<DevicesFile>(this.#file, { version: 1, devices: [] });
    this.#devices = Array.isArray(f.devices)
      ? f.devices.filter((d) => d && typeof d.tokenHash === 'string')
      : [];
    // Pre-proof ActivityKit tokens cannot authorize delivery or suppress ordinary alerts.
    for (const device of this.#devices) {
      const push = device.nativePush;
      if (!push) continue;
      if (typeof push.pushToStartToken !== 'string' || !push.pushToStartToken.includes('.'))
        delete push.pushToStartToken;
      push.activities = Object.fromEntries(
        Object.entries(push.activities ?? {}).filter(
          ([, token]) => typeof token === 'string' && token.includes('.'),
        ),
      );
    }
  }

  /* ---------------- pairing (desktop side) ---------------- */

  /** A new invitation; any older one stops working. A QR carries 128 random bits, a typed code eight digits. */
  start(typed = false): PairingInvitation {
    const address = new URL(this.#deps.address()).origin;
    const code = typed
      ? Array.from({ length: PAIRING.codeDigits }, () => randomInt(10)).join('')
      : randomBytes(PAIRING_QR.secretBytes).toString('base64url');
    const until = this.#now() + PAIRING.codeTtlMs;
    this.#code = { code, secret: !typed, expiresAt: until, failures: 0 };
    const expiresAt = new Date(until).toISOString();
    if (typed) return { typed: { address, code }, expiresAt };
    const query = new URLSearchParams({ v: PAIRING_QR.version, secret: code, host: address });
    return { qr: `${APP_SLUG}://pair?${query}`, expiresAt };
  }

  /** A pinned Connect phone may send this code, derived from the QR it scanned. Nobody types it. */
  startConnect(peer: string, code: string): void {
    this.cancel(true);
    this.#connectCode = { peer, code, expiresAt: this.#now() + PAIRING.codeTtlMs, failures: 0 };
  }

  /** Stop pairing: drop the code and refuse any phone still waiting. */
  cancel(connect?: boolean): void {
    if (connect !== true) this.#code = null;
    if (connect !== false) this.#connectCode = null;
    for (const [id, p] of this.#pending)
      if (connect === undefined || connect === !!p.connectPeer) this.#finish(id, null, 'cancelled');
  }

  pairedPeer(peer: string): string | undefined {
    // A failed removal still owns this pin until the retry is durable.
    return this.#devices.find((d) => d.connectPeer === peer)?.id;
  }

  pendingList(): PendingPairing[] {
    return [...this.#pending.values()].map((p) => p.info);
  }

  /** The desktop compared the words (ob-pair step 3). */
  async confirm(pairingId: string, accept: boolean): Promise<boolean> {
    const p = this.#pending.get(pairingId);
    if (!p || p.registering || this.#closed) return false;
    if (!accept) {
      this.#finish(pairingId, null, 'rejected');
      return true;
    }
    const token = randomBytes(32).toString('base64url');
    const device: StoredDevice = {
      id: randomUUID(),
      name: p.info.deviceName,
      kind: p.info.kind,
      // A downgrade that only recognises the legacy token format must fail closed.
      tokenHash: p.connectPeer ? `connect.${sha256(token)}` : sha256(token),
      ...(p.connectPeer ? { connectPeer: p.connectPeer } : {}),
      createdAt: new Date(this.#now()).toISOString(),
      ...(p.identity ? { identity: p.identity } : {}),
    };
    p.registering = device;
    this.#devices.push(device);
    try {
      await this.#save(true);
    } catch (error) {
      this.#finish(pairingId, null, 'cancelled');
      throw error;
    }
    if (!this.#pending.has(pairingId)) {
      await this.#write;
      return false;
    }
    if (!this.has(device.id)) {
      this.#finish(pairingId, null, 'cancelled');
      return false;
    }
    this.#finish(pairingId, { deviceId: device.id, token }, 'paired');
    this.#changed();
    return true;
  }

  /* ---------------- DeviceAuthority (WS hello) ---------------- */

  async pair(req: {
    code?: string;
    secret?: string;
    deviceName: string;
    kind: 'installed-app' | 'browser';
    peer: PeerInfo;
  }): Promise<PairingAttempt | null> {
    // A code belongs to one kind of connection. Trying it on the other neither works nor uses it up.
    const connect = req.peer.connectPeer;
    const active = connect ? this.#connectCode : this.#code;
    const drop = () => {
      if (connect) this.#connectCode = null;
      else this.#code = null;
    };
    if (!active || (connect && this.#connectCode?.peer !== connect)) return null;
    if (this.#now() > active.expiresAt) {
      drop();
      return null;
    }
    // A QR's secret and a typed code are never taken for one another.
    const sent = active.secret ? req.secret : req.code?.replace(/\D/g, '');
    if (!sent || !secretEquals(sent, active.code)) {
      active.failures += 1;
      if (active.failures >= PAIRING.maxFailuresPerCode) {
        drop();
        this.#deps.log.warn('pairing code burned after too many wrong attempts');
      }
      return null;
    }
    drop(); // single use
    const pairingId = randomUUID();
    const expiresAt = new Date(this.#now() + PAIRING.confirmTtlMs).toISOString();
    const info: PendingPairing = {
      pairingId,
      ...(req.peer.connectPeer ? { connect: true as const } : {}),
      deviceName: req.deviceName,
      kind: req.kind,
      words: wordsFor(randomBytes(3)),
      expiresAt,
    };
    let resolve!: Pending['resolve'];
    const result = new Promise<{ deviceId: string; token: string } | null>((r) => {
      resolve = r;
    });
    const timer = setTimeout(() => this.#finish(pairingId, null, 'expired'), PAIRING.confirmTtlMs);
    timer.unref?.();
    this.#pending.set(pairingId, {
      info,
      identity: req.peer.identity,
      connectPeer: req.peer.connectPeer,
      timer,
      resolve,
    });
    this.#deps.bus.emit('pairing.pending', info);
    return {
      pairingId,
      words: info.words,
      expiresAt,
      result,
      abandon: () => this.#finish(pairingId, null, 'cancelled'),
    };
  }

  async verify(token: string, connectPeer?: string): Promise<{ deviceId: string } | null> {
    const h = Buffer.from(sha256(token), 'hex');
    let found: StoredDevice | null = null;
    for (const d of this.#devices) {
      if (connectPeer !== d.connectPeer || d.tokenHash.startsWith('connect.') !== !!connectPeer) continue;
      const stored = Buffer.from(connectPeer ? d.tokenHash.slice('connect.'.length) : d.tokenHash, 'hex');
      if (stored.length === h.length && timingSafeEqual(stored, h)) found = d;
    }
    if (!found || this.#revoking.has(found.id)) return null;
    found.lastSeenAt = new Date(this.#now()).toISOString();
    void this.#save();
    return { deviceId: found.id };
  }

  connected(deviceId: string, live: boolean): void {
    const d = this.#devices.find((x) => x.id === deviceId);
    if (!d) return;
    if (!live) {
      d.lastSeenAt = new Date(this.#now()).toISOString();
      void this.#save();
    }
    // The WS server updates its client set after this call; emit on the next tick.
    setImmediate(() => this.#changed());
  }

  /* ---------------- device list ---------------- */

  list(): PairedDevice[] {
    const live = this.#deps.connectedDeviceIds();
    return this.#devices.map((d) => ({
      id: d.id,
      name: d.name,
      kind: d.kind,
      createdAt: d.createdAt,
      ...(d.lastSeenAt ? { lastSeenAt: d.lastSeenAt } : {}),
      notificationsAllowed: this.#allowed(d),
      revokePending: this.#revoking.has(d.id),
      push: !!d.nativePush,
      connected: live.has(d.id),
      ...(d.connectPeer ? { connect: this.access(d.id) } : {}),
    }));
  }

  has(deviceId: string): boolean {
    return this.get(deviceId) !== undefined;
  }

  get(id: string): StoredDevice | undefined {
    return this.#revoking.has(id) ? undefined : this.#devices.find((d) => d.id === id);
  }

  /** Every paired Connect peer, including one whose removal still waits for the disk. */
  connectPeers(): Array<{ deviceId: string; peer: string }> {
    return this.#devices.flatMap((d) => (d.connectPeer ? [{ deviceId: d.id, peer: d.connectPeer }] : []));
  }

  /* ---------------- access (Connect phones) ---------------- */

  /** Read again for every request, event and queued prompt. An unknown or removed device gets the least. */
  access(id: string | undefined): ConnectAccess {
    const d = id === undefined ? undefined : this.get(id);
    if (!d) return { access: 'limited', locked: true };
    const { access = 'full', locked = false } = d.connectAccess ?? {};
    // Written by a newer build or by hand: only the known value widens.
    return { access: access === 'full' ? 'full' : 'limited', locked: locked !== false };
  }

  /** The phone's own change is refused while the desktop holds the lock. */
  async setAccess(
    id: string,
    change: Partial<ConnectAccess>,
    by: 'desktop' | 'device',
  ): Promise<ConnectAccess> {
    const d = this.get(id) ?? fail('not_found', 'No such device');
    if (!d.connectPeer) return fail('unsupported', 'This device does not use the managed connection.');
    const current = this.access(id);
    if (by === 'device' && current.locked)
      return fail('forbidden', 'Access for this phone can only be changed on the computer.');
    const next = { ...current, ...change };
    // Restrictions apply immediately. Neither full access nor an unlock may be used before it is durable.
    const restricted: ConnectAccess = {
      access: current.access === 'limited' ? 'limited' : next.access,
      locked: current.locked || next.locked,
    };
    d.connectAccess = restricted;
    try {
      await this.#save(true, { device: d, access: next, from: restricted });
    } finally {
      this.#changed();
    }
    return this.access(id);
  }

  /** The phone says it with each connection. */
  async identify(id: string, installation: NonNullable<StoredDevice['installation']>): Promise<void> {
    const d = this.get(id) ?? fail('not_found', 'No such device');
    const { value, system } = installation;
    if (d.installation?.value === value && d.installation.system === system) return;
    d.installation = { value, system };
    await this.#save(true);
    this.#changed();
  }

  /** Token dies, sockets close with 4410, the push registration goes with the record (st-revoke). */
  async revoke(id: string): Promise<boolean> {
    if (this.#closed) fail('conflict', 'The app is closing.');
    if (!this.#devices.some((d) => d.id === id)) return false;
    this.#revoking.add(id);
    // Drop authority now. The WS server reserves only the self-unpair reply.
    const removal = this.#save(true).catch(() => this.#save(true, undefined, true));
    this.#removals.add(removal);
    this.#deps.dropDevice(id);
    try {
      await removal;
      this.#devices = this.#devices.filter((d) => d.id !== id);
      this.#revoking.delete(id);
      return true;
    } finally {
      // A failed removal stays blocked and visible for desktop retry.
      this.#removals.delete(removal);
      this.#changed();
    }
  }

  #allowed(d: StoredDevice): boolean {
    return d.notificationsAllowed === true && !this.#revoking.has(d.id) && !this.#permissionWrites.has(d.id);
  }

  async allowNotifications(id: string, allowed: boolean): Promise<void> {
    const d = this.get(id) ?? fail('not_found', 'No such device');
    if (this.#permissionWrites.has(id)) return fail('conflict', 'Notification permission is being saved');
    this.#permissionWrites.add(id);
    try {
      await this.#save(true, { device: d, allowed });
    } finally {
      this.#permissionWrites.delete(id);
      this.#changed();
    }
  }

  notificationPreferences(id: string): NotificationPreferences {
    const device = this.get(id) ?? fail('not_found', 'No such device');
    const stored = notificationPreferencesSchema.safeParse(device.notificationPreferences ?? {});
    if (!stored.success) {
      // Written by a newer build (or damaged): the device keeps its defaults instead of failing the call.
      this.#deps.log.warn('stored notification preferences are unreadable; using defaults', {
        deviceId: id,
        issues: stored.error.issues.map((i) => `${i.path.join('.')}: ${i.code}`),
      });
    }
    const prefs = stored.success ? stored.data : notificationPreferencesSchema.parse({});
    // Lock Screen buttons use the direct answer path, which must never answer a Connect request.
    if (device.connectPeer) prefs.standard.approvalOnLockScreen = false;
    return prefs;
  }

  async setNotificationPreferences(
    id: string,
    preferences: NotificationPreferences,
  ): Promise<NotificationPreferences> {
    const device = this.get(id) ?? fail('not_found', 'No such device');
    device.notificationPreferences = preferences;
    await this.#save();
    this.#changed();
    return preferences;
  }

  /* ---------------- native push ---------------- */

  async setNativePush(
    id: string,
    registration: Omit<NativePushRegistration, 'activities' | 'createdAt'>,
  ): Promise<void> {
    const d = this.get(id) ?? fail('not_found', 'No such device');
    await this.#replaceNative(d, {
      ...registration,
      ...(d.nativePush?.summary === undefined ? {} : { summary: d.nativePush.summary }),
      activities:
        d.nativePush?.environment === registration.environment &&
        d.nativePush.deviceToken === registration.deviceToken &&
        d.nativePush.encryptionKey === registration.encryptionKey &&
        d.nativePush.capability === registration.capability
          ? d.nativePush.activities
          : {},
      createdAt: new Date(this.#now()).toISOString(),
    });
  }

  async setSummary(id: string, enabled: boolean): Promise<void> {
    const device = this.get(id);
    const registration = device?.nativePush;
    if (!device || !registration) return fail('conflict', 'Register native push first');
    // The same setting may still be on its way to disk: this caller shares that write's outcome.
    if (!!registration.summary === enabled) return this.#summaryWrites.get(id);
    const write = this.#replaceNative(device, { ...registration, summary: enabled, activities: {} });
    this.#summaryWrites.set(id, write);
    try {
      await write;
    } finally {
      if (this.#summaryWrites.get(id) === write) this.#summaryWrites.delete(id);
    }
  }

  async setNativeActivity(id: string, key: string | undefined, token: string | null): Promise<void> {
    const device = this.get(id);
    const registration = device?.nativePush;
    if (!device || !registration) {
      if (token) fail('conflict', 'Register native push before uploading activity tokens');
      return;
    }
    const next = { ...registration, activities: { ...registration.activities } };
    if (key === undefined) {
      if (!token || registration.pushToStartToken === token) return;
      next.pushToStartToken = token;
    } else if ((registration.activities[key] ?? null) === token) return;
    else if (token) {
      // iOS shows a handful. The oldest goes first, so a phone cannot make the file grow without end.
      for (const old of Object.keys(next.activities).slice(0, -(MAX_ACTIVITIES - 1)))
        delete next.activities[old];
      next.activities[key] = token;
    } else delete next.activities[key];
    await this.#replaceNative(device, next);
  }

  async dropNativePush(id: string, registration: NativePushRegistration): Promise<void> {
    const d = this.#devices.find((x) => x.id === id && x.nativePush === registration);
    if (d) await this.#replaceNative(d, undefined);
  }

  async dropNativePushToStart(id: string): Promise<void> {
    const d = this.get(id);
    if (!d?.nativePush?.pushToStartToken) return;
    const { pushToStartToken: _, ...next } = d.nativePush;
    await this.#replaceNative(d, next);
  }

  /** A failed write must not make a retry look like an already saved token. */
  async #replaceNative(device: StoredDevice, next: NativePushRegistration | undefined): Promise<void> {
    const previous = device.nativePush;
    if (next) device.nativePush = next;
    else delete device.nativePush;
    try {
      await this.#save(true);
    } catch (error) {
      if (device.nativePush === next) {
        if (previous) device.nativePush = previous;
        else delete device.nativePush;
      }
      throw error;
    }
    this.#changed();
  }

  canDeliverNative(deviceId: string, registration: NativePushRegistration): boolean {
    const device = this.get(deviceId);
    return !!device && this.#allowed(device) && device.nativePush === registration;
  }

  nativePushTargets(): Array<{ deviceId: string; registration: NativePushRegistration; connect: boolean }> {
    return this.#devices.flatMap((d) =>
      this.#allowed(d) && d.nativePush
        ? [{ deviceId: d.id, registration: d.nativePush, connect: !!d.connectPeer }]
        : [],
    );
  }

  /** Daemon stop: finish pending writes, then write nothing more (sockets close after this). */
  async close(): Promise<void> {
    this.#closed = true;
    await Promise.allSettled(this.#removals);
    return this.#write;
  }

  /* ---------------- internals ---------------- */

  #finish(
    pairingId: string,
    value: { deviceId: string; token: string } | null,
    outcome: 'paired' | 'rejected' | 'expired' | 'cancelled',
  ): void {
    const p = this.#pending.get(pairingId);
    if (!p) return;
    this.#pending.delete(pairingId);
    if (!value && p.registering) {
      this.#devices = this.#devices.filter((d) => d !== p.registering);
      void this.#save();
    }
    clearTimeout(p.timer);
    p.resolve(value);
    this.#deps.bus.emit('pairing.resolved', { pairingId, outcome });
  }

  #changed(): void {
    this.#deps.bus.emit('devices.changed', this.list());
  }

  notificationsAllowed(id: string): boolean {
    const d = this.get(id);
    return !!d && this.#allowed(d);
  }

  #save(
    strict = false,
    permission?:
      | { device: StoredDevice; allowed: boolean }
      | { device: StoredDevice; access: ConnectAccess; from: ConnectAccess },
    removalRetry = false,
  ): Promise<void> {
    if (this.#closed && !removalRetry)
      return strict ? Promise.reject(new Error('Device store closed')) : this.#write;
    const records = this.#devices
      .filter((d) => !this.#revoking.has(d.id))
      .map((device) => ({ device, snapshot: { ...device } }));
    const write = this.#write.then(async () => {
      // A concurrent last-seen write must never persist an unconfirmed permission
      // or undo a grant that completed while that write waited in the queue.
      const devices = records.map(({ device, snapshot }) => ({
        ...snapshot,
        notificationsAllowed:
          permission?.device === device && 'allowed' in permission
            ? permission.allowed
            : device.notificationsAllowed,
        connectAccess:
          permission?.device === device && 'access' in permission ? permission.access : device.connectAccess,
      }));
      await writeJson(this.#file, { version: 1, devices } satisfies DevicesFile);
      // Before the next queued write, which saves what the device holds then.
      if (permission && 'allowed' in permission) permission.device.notificationsAllowed = permission.allowed;
      // A newer change wins: it may have restricted the phone meanwhile.
      else if (permission && permission.device.connectAccess === permission.from)
        permission.device.connectAccess = permission.access;
    });
    this.#write = write.catch((e) => {
      this.#deps.log.error('could not write devices.json', { error: String(e) });
    });
    return strict ? write : this.#write;
  }
}
