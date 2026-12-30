import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { type ConnectScope, envVar } from '@aieditor/shared';

/** The only switch that lets a local entitlement widen a Connect caller. Off unless the owner sets it. */
export const CONNECT_BETA_ENV = envVar('CONNECT_BETA');
export const ENTITLEMENT_FILE = 'connect-beta-entitlement.json';
/** A manual entitlement may not outlive a day: renewal is a deliberate act, never automatic. */
export const ENTITLEMENT_MAX_MS = 24 * 60 * 60 * 1000;
/** How long a read answer is reused. Expiry itself is checked against the clock on every call. */
const REFRESH_MS = 2_000;
const CLOCK_SKEW_MS = 60_000;

export interface ConnectEntitlement {
  version: 1;
  /** Opaque account id of whoever issued the grant. Informational here: the desktop never calls out to check it. */
  account: string;
  /** The one paired device this widens. */
  deviceId: string;
  issuedAt: number;
  expiresAt: number;
}

function parse(value: unknown): ConnectEntitlement | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.version !== 1) return null;
  if (typeof record.account !== 'string' || !record.account || record.account.length > 200) return null;
  if (typeof record.deviceId !== 'string' || !record.deviceId || record.deviceId.length > 200) return null;
  if (!Number.isSafeInteger(record.issuedAt) || !Number.isSafeInteger(record.expiresAt)) return null;
  return {
    version: 1,
    account: record.account,
    deviceId: record.deviceId,
    issuedAt: record.issuedAt as number,
    expiresAt: record.expiresAt as number,
  };
}

/** True while this record widens exactly this device. Unknown, malformed, early, expired or over-long records deny. */
export function entitled(
  record: ConnectEntitlement | null,
  deviceId: string | undefined,
  now: number,
): boolean {
  if (!record || !deviceId || record.deviceId !== deviceId) return false;
  if (record.issuedAt > now + CLOCK_SKEW_MS) return false;
  if (record.expiresAt <= now) return false;
  return record.expiresAt - record.issuedAt <= ENTITLEMENT_MAX_MS;
}

/**
 * Local, manually issued beta entitlements.
 *
 * The desktop is the only authority: a phone, a relay or a grant cannot ask for one, and a record is ignored unless
 * the owner turned the beta switch on. Every unknown state denies, and expiry is rechecked per request so a socket
 * that stays open past the end of an entitlement loses the widened scope.
 */
export class ConnectEntitlements {
  readonly #file: string;
  readonly #enabled: boolean;
  readonly #now: () => number;
  #record: ConnectEntitlement | null = null;
  #readAt = Number.NEGATIVE_INFINITY;
  #reading: Promise<void> | undefined;

  constructor(opts: { dataDir: string; enabled?: boolean; now?: () => number }) {
    this.#file = path.join(opts.dataDir, ENTITLEMENT_FILE);
    this.#enabled = opts.enabled ?? process.env[CONNECT_BETA_ENV] === '1';
    this.#now = opts.now ?? Date.now;
  }

  async load(): Promise<void> {
    await this.#refresh(true);
  }

  /** What this device may do right now. */
  scope(deviceId: string | undefined): ConnectScope {
    if (!this.#enabled) return 'restricted';
    void this.#refresh(false);
    return entitled(this.#record, deviceId, this.#now()) ? 'parity' : 'restricted';
  }

  async #refresh(force: boolean): Promise<void> {
    if (this.#reading) return this.#reading;
    if (!force && this.#now() - this.#readAt < REFRESH_MS) return;
    this.#reading = (async () => {
      try {
        this.#record = parse(JSON.parse(await readFile(this.#file, 'utf8')));
      } catch {
        // Missing, unreadable or malformed: deny.
        this.#record = null;
      }
      this.#readAt = this.#now();
    })().finally(() => {
      this.#reading = undefined;
    });
    return this.#reading;
  }
}
