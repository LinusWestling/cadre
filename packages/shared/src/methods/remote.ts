/** Remote access, paired devices and push (D2, D7, D17, D27). */
import { z } from 'zod';
import type { PairedDevice, PairingCode, RemoteProviderInfo, RemoteStatus } from '../domain/system.ts';
import { def } from './def.ts';
import { empty } from './schemas.ts';

export const remoteMethods = {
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
  'pairing.cancel': def<null>()(empty, 'desktop'),
  'devices.list': def<PairedDevice[]>()(empty, 'desktop'),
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
  /** Whether this device has a push subscription on file (ph-profile, ph-confirm). */
  'push.status': def<{ subscribed: boolean }>()(empty, 'device'),
  /** Phone: remove its own pairing (ph-profile "Unpair this phone"). */
  'devices.unpairSelf': def<null>()(empty, 'device'),
} as const;
