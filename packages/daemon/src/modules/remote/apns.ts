import {
  createCipheriv,
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign,
} from 'node:crypto';
import path from 'node:path';
import { type APP_NAME, APP_SLUG, type NotificationPreferences, PHONE_STATUS } from '@aieditor/shared';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import type { NativePushRegistration } from './devices.ts';

export interface RelayKeys {
  /** DER SubjectPublicKeyInfo, base64url. Registered by the phone with its APNs token. */
  publicKey: string;
  /** DER PKCS#8, base64url. Stays in this installation's data directory (0600). */
  privateKey: string;
}

export async function loadOrCreateRelayKeys(dataDir: string): Promise<RelayKeys> {
  const file = path.join(dataDir, 'push-relay.json');
  const stored = await readJson<Partial<RelayKeys>>(file, {});
  if (stored.publicKey && stored.privateKey) return stored as RelayKeys;
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const keys = {
    publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
  };
  await writeJson(file, keys);
  return keys;
}

export interface NativeAlert {
  version: 1;
  kind: 'approval' | 'finished' | 'usageLimit' | 'login';
  title: string;
  body: string;
  path: string;
  sessionId?: string;
  approval?: {
    requestId: string;
    allowOptionId: string;
    denyOptionId: string;
    authenticate: boolean;
  };
}

/** Version byte + 12-byte nonce + AES-256-GCM ciphertext and 16-byte tag, base64url (CryptoKit compatible). */
export function encryptNativeAlert(keyBase64: string, alert: NativeAlert, nonce = randomBytes(12)): string {
  const key = Buffer.from(keyBase64, 'base64url');
  if (key.length !== 32 || nonce.length !== 12) throw new Error('bad native push key or nonce');
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(alert), 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return Buffer.concat([Buffer.from([1]), nonce, encrypted]).toString('base64url');
}

/** The generic step text of each card kind: ActivityKit content-state crosses the relay in the clear. */
export const PUSHED_STEP = {
  working: PHONE_STATUS.working,
  waiting: PHONE_STATUS.permission,
  finished: PHONE_STATUS.completed,
  failed: 'Agent stopped',
} as const;

/**
 * The Live Activity content a push may carry (Live Activity v2, D121): the app's `ActivityState` without anything
 * the user wrote or the agent said. Besides the kind and opaque ids it holds only small counts and times: the plan
 * position, sub-agents working and done, tool calls, and why a stopped session needs you.
 */
export type NativeActivityState = {
  summary?: { working: number; waiting: number; done: number; projects: number };
  startedAt: number;
  route: '';
  host: '';
  buttons: boolean;
  endedAt?: number;
  plan?: { done: number; total: number; current: number };
  agents?: { working: number; done: number };
  tools?: number;
  failure?: 'error' | 'stopped' | 'signIn' | 'usageLimit';
  resetsAt?: number;
  request?: {
    id: string;
    title: typeof PHONE_STATUS.permission;
    allowOptionId: string;
    denyOptionId: string;
    askedAt: number;
  };
} & {
  [K in keyof typeof PUSHED_STEP]: {
    kind: K;
    step: (typeof PUSHED_STEP)[K] | (K extends 'waiting' ? typeof PHONE_STATUS.questions : never);
  };
}[keyof typeof PUSHED_STEP];

export interface NativeActivityPush {
  version: 1;
  kind: 'activity';
  deviceToken: string;
  registrationToken: string;
  environment: 'production' | 'sandbox';
  event: 'start' | 'update' | 'end';
  contentState: NativeActivityState;
  notify?: boolean;
  attributes?: { key: string; sessionId: string; title: typeof APP_NAME; repo: ''; provider: '' };
  timestamp: number;
  dismissalDate?: number;
  topic: string;
}

type RelayBody = Record<string, unknown> | NativeActivityPush;

export interface PushResult {
  status: number;
  /** The token is gone: delete the registration. */
  gone: boolean;
  ok: boolean;
}

/** `revoked`: the relay no longer honours this registration's capability (D120); the phone must register again. */
export type NativePushResult = PushResult & { revoked: boolean; apnsStatus?: number };
export type RelayFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: Buffer },
) => Promise<{ status: number; json?: () => Promise<unknown> }>;

export class NativePushSender {
  #keys: RelayKeys;
  #relayUrl: () => string;
  #fetch: RelayFetch;
  #now: () => number;

  constructor(opts: { keys: RelayKeys; relayUrl: () => string; fetch?: RelayFetch; now?: () => number }) {
    this.#keys = opts.keys;
    this.#relayUrl = opts.relayUrl;
    this.#fetch =
      opts.fetch ??
      ((url, init) =>
        fetch(url, {
          ...init,
          redirect: 'error',
          body: new Uint8Array(init.body),
          signal: AbortSignal.timeout(15_000),
        }));
    this.#now = opts.now ?? Date.now;
  }

  get publicKey(): string {
    return this.#keys.publicKey;
  }

  async sendAlert(
    registration: NativePushRegistration,
    alert: NativeAlert,
    preferences: NotificationPreferences,
    opts: { ttl: number; topic: string },
  ): Promise<NativePushResult> {
    const approval = alert.approval;
    const personalized = {
      ...alert,
      ...(approval
        ? { approval: { ...approval, authenticate: preferences.standard.approvalOnLockScreen } }
        : {}),
    };
    return this.#send(registration.capability, {
      version: 1,
      kind: 'alert',
      deviceToken: registration.deviceToken,
      environment: registration.environment,
      notification: alert.kind,
      ciphertext: encryptNativeAlert(registration.encryptionKey, personalized),
      ttl: opts.ttl,
      topic: createHash('sha256').update(opts.topic).digest('hex'),
    });
  }

  async sendActivity(
    registration: NativePushRegistration,
    activity: NativeActivityPush,
  ): Promise<NativePushResult> {
    const result = await this.#send(registration.capability, activity);
    // Older relays strictly validate the original phrases before forwarding anything.
    // Retry only that rejection, never an ambiguous delivery or a network failure.
    const state = activity.contentState;
    if (result.status !== 400 || state.kind === 'failed' || state.summary) return result;
    const legacy = { working: 'Agent is working', waiting: 'An agent needs you', finished: 'Agent finished' };
    return this.#send(registration.capability, {
      ...activity,
      contentState: {
        ...state,
        step: legacy[state.kind],
        ...(state.request ? { request: { ...state.request, title: 'Approval needed' } } : {}),
      },
    });
  }

  async #send(capability: string, value: RelayBody): Promise<NativePushResult> {
    const base = new URL(this.#relayUrl());
    if (base.protocol !== 'https:') throw new Error('push relay must use HTTPS');
    const body = Buffer.from(JSON.stringify(value));
    if (body.length > 12_000) throw new Error('native push payload too large');
    const timestamp = String(this.#now());
    const digest = createHash('sha256').update(body).digest('base64url');
    const signature = sign(
      'sha256',
      Buffer.from(`${APP_SLUG.toUpperCase()}-PUSH-V1\n${timestamp}\n${digest}`),
      {
        key: createPrivateKey({
          key: Buffer.from(this.#keys.privateKey, 'base64url'),
          format: 'der',
          type: 'pkcs8',
        }),
        dsaEncoding: 'ieee-p1363',
      },
    ).toString('base64url');
    const response = await this.#fetch(new URL('/v1/push', base).href, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [`x-${APP_SLUG}-capability`]: capability,
        [`x-${APP_SLUG}-timestamp`]: timestamp,
        [`x-${APP_SLUG}-signature`]: signature,
      },
      body,
    });
    // The relay wraps APNs refusals in 502. Only retain the numeric upstream status, never the body.
    let apnsStatus: number | undefined;
    if (response.status === 502 && response.json) {
      const detail = await response.json().catch(() => null);
      if (detail && typeof detail === 'object' && 'status' in detail) {
        const status = detail.status;
        if (typeof status === 'number' && Number.isInteger(status) && status >= 300 && status < 600)
          apnsStatus = status;
      }
    }
    return {
      ...(apnsStatus !== undefined ? { apnsStatus } : {}),
      status: response.status,
      gone: response.status === 410,
      revoked: response.status === 403,
      ok: response.status < 300,
    };
  }
}
