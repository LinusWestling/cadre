/** Remote access, paired devices and push (D2, D7, D17, D27). */
import { z } from 'zod';
import type { ConnectAccess } from '../connectAccess.ts';
import {
  type NotificationPreferences,
  notificationPreferencesSchema,
} from '../domain/notificationPreferences.ts';
import type {
  ConnectInvitation,
  ConnectPlan,
  ConnectStatus,
  PairedDevice,
  PairingCode,
  RemoteProviderInfo,
  RemoteStatus,
} from '../domain/system.ts';
import { def } from './def.ts';
import { empty } from './schemas.ts';

const apnsToken = z.string().regex(/^[0-9a-f]{64,512}$/i);
const activityAddress = z.string().regex(/^[a-f0-9]{64,512}\.[A-Za-z0-9_-]{86}$/);
const nativeEnvironment = z.enum(['production', 'sandbox']);

const connectScope = z.enum(['full', 'limited']);
const pairingRoute = z.object({ connect: z.literal(true).optional() }).strict();

export const remoteMethods = {
  /** Null: this daemon runs without the desktop app, so it has nowhere to keep an account. */
  'connect.status': def<ConnectStatus | null>()(empty, 'desktop'),
  /** The first request to the relay. Also starts over after `gone`. */
  'connect.turnOn': def<ConnectStatus>()(empty, 'desktop'),
  /** Unpairs every Connect phone and deletes the account. */
  'connect.turnOff': def<ConnectStatus>()(empty, 'desktop'),
  /** Move an account here. The other computer and its phones lose it. */
  'connect.recover': def<ConnectStatus>()(
    z.strictObject({ code: z.string().regex(/^[a-f0-9]{64}\.[A-Za-z0-9_-]{43}$/) }),
    'desktop',
  ),
  /** The explicit copy action. The only call that returns this secret. */
  'connect.recoveryCode': def<{ code: string }>()(empty, 'desktop'),
  /** A new QR for one more phone. The previous one stops working. */
  'connect.pair': def<ConnectInvitation>()(empty, 'desktop'),
  /** Dial again now. */
  'connect.retry': def<ConnectStatus>()(empty, 'desktop'),
  'connect.plan': def<ConnectPlan>()(empty, 'desktop'),
  /** A page to open in the browser, always on the payment provider's own host. */
  'connect.checkout': def<{ url: string }>()(
    z.strictObject({ plan: z.enum(['monthly', 'annual']), currency: z.enum(['SEK', 'EUR', 'USD']) }),
    'desktop',
  ),
  'remote.status': def<RemoteStatus>()(empty, 'device'),
  'remote.enable': def<RemoteStatus>()(
    z
      .object({
        provider: z.enum(['tailscale', 'cloudflare']),
        hostname: z.string().max(253).optional(),
        /** Cloudflare: the email the Access policy allows (shown in setup; the policy lives in Cloudflare). */
        accessEmail: z.email().max(254).optional(),
      })
      .strict(),
    'desktop',
  ),
  'remote.disable': def<RemoteStatus>()(empty, 'desktop'),
  'remote.providers': def<RemoteProviderInfo[]>()(empty, 'desktop'),
  'pairing.start': def<PairingCode>()(empty, 'desktop'),
  /** Desktop compares the words with the phone's screen (ob-pair step 3). */
  'pairing.confirm': def<null>()(
    z.object({ pairingId: z.string().min(1).max(64), accept: z.boolean() }).strict(),
    'desktop',
  ),
  'pairing.cancel': def<null>()(pairingRoute, 'desktop'),
  'devices.list': def<PairedDevice[]>()(empty, 'desktop'),
  'devices.notificationPreferences.get': def<NotificationPreferences>()(empty, 'device'),
  /** Replace the caller's preferences. Omitted fields take their defaults. */
  'devices.notificationPreferences.set': def<NotificationPreferences>()(
    notificationPreferencesSchema,
    'device',
  ),
  'devices.allowNotifications': def<null>()(
    z.object({ deviceId: z.string(), allowed: z.boolean() }).strict(),
    'desktop',
  ),
  /** Desktop: what one Connect phone may do, and whether that phone may change it. Applies at once. */
  'devices.setAccess': def<null>()(
    z
      .strictObject({ deviceId: z.string(), access: connectScope.optional(), locked: z.boolean().optional() })
      .refine((p) => p.access !== undefined || p.locked !== undefined, 'nothing to change'),
    'desktop',
  ),
  /** Connect phone: its own access. Allowed in limited access too, so lowering it is never a one-way trip. */
  'devices.access.get': def<ConnectAccess>()(empty, 'device'),
  'devices.access.set': def<ConnectAccess>()(z.strictObject({ access: connectScope }), 'device'),
  'devices.revoke': def<null>()(z.object({ deviceId: z.string() }).strict(), 'desktop'),
  'push.vapidKey': def<{ publicKey: string }>()(empty, 'device'),
  'push.subscribe': def<null>()(
    z
      .object({
        endpoint: z.url().max(2048),
        expirationTime: z.number().nullable().optional(),
        keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }).strict(),
      })
      .strict(),
    'device',
  ),
  'push.unsubscribe': def<null>()(empty, 'device'),
  /**
   * Where the native app registers this daemon's public key for relayed APNs pushes (it proves itself to the
   * relay with App Attest, D120). `registered`: this daemon already holds a capability for that APNs token.
   */
  'push.native.registration': def<{
    relayUrl: string;
    publicKey: string;
    registered: boolean;
    keyGeneration?: string;
  }>()(z.object({ deviceToken: apnsToken }).strict(), 'device'),
  /** APNs registration, its relay capability and the separate end-to-end alert encryption key. */
  'push.native.register': def<null>()(
    z
      .object({
        deviceToken: apnsToken,
        capability: z.string().min(20).max(4096),
        encryptionKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
        environment: nativeEnvironment,
        pushToStartToken: z.union([activityAddress, apnsToken]).optional(),
      })
      .strict(),
    'device',
  ),
  /** Enable one activity for this phone, replacing per-session pushes. */
  'push.native.summary': def<null>()(z.object({ enabled: z.boolean() }).strict(), 'device'),
  /** Omit key for the push-to-start token. A null token removes an ended activity. */
  'push.native.activity': def<null>()(
    z
      .object({
        key: z
          .string()
          .min(1)
          .max(128)
          .refine((k) => !Object.hasOwn(Object.prototype, k))
          .optional(),
        token: activityAddress.nullable(),
      })
      .strict(),
    'device',
  ),
  /** Whether this device has a push subscription on file (ph-profile, ph-confirm). */
  'push.status': def<{ subscribed: boolean; allowed?: boolean }>()(empty, 'device'),
  /** Phone: remove its own pairing (ph-profile "Unpair this phone"). */
  'devices.unpairSelf': def<null>()(empty, 'device'),
} as const;
