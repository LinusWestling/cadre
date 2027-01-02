import {
  DEVICE_SYSTEMS,
  SUBSCRIPTION_STATES,
  SUBSCRIPTION_STORES,
  type Subscription,
  type SubscriptionState,
} from '@aieditor/shared';
import { z } from 'zod';
import { type Answer, ours } from './api.ts';

const DAY = 24 * 60 * 60_000;
const ref = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
/** A kind of device that this version doesn't know is still one of the devices. */
export const deviceRecord = z.object({
  id: ref,
  system: z.enum(DEVICE_SYSTEMS).nullable().catch(null),
  added: z.number().nonnegative(),
});
export type Device = z.infer<typeof deviceRecord>;
/** The service counts days. */
const devices = z
  .array(deviceRecord)
  .max(20)
  .transform((all) => all.map((one) => ({ ...one, added: one.added * DAY })));

const subscription = z.object({
  // A store's own name for it. Never read, only told apart.
  id: z.string().max(255),
  store: z.enum(SUBSCRIPTION_STORES),
  plan: z.enum(['monthly', 'yearly']),
  state: z.enum(SUBSCRIPTION_STATES),
  until: z.int().positive().nullable(),
  renews: z.boolean(),
});
const paying = z.enum(['open', 'processing']);
const view = z.object({
  state: z.enum([...SUBSCRIPTION_STATES, 'none', 'unknown']),
  subs: z.array(subscription).max(20),
  paying: z.union([paying, z.object({ is: paying }).transform(({ is }) => is)]).nullable(),
  devices,
});
export interface View {
  state: SubscriptionState | 'none' | 'unknown';
  subs: Subscription[];
  paying: 'open' | 'processing' | null;
  devices: Device[];
}

const claims = z.object({ iat: z.int().positive(), phones: z.int().min(0).max(2) });
const proof = z.object({
  token: z
    .string()
    .max(768)
    .regex(/^[\w-]+\.[\w-]+\.[\w-]+$/)
    .nullable(),
  until: z.int().positive().nullable(),
  devices,
});
/** `lasts`: for so long from now, whatever this computer's clock says. `phones`: how many it lets through. */
export interface Proof {
  token: string;
  until: number;
  lasts: number;
  phones: number;
}

/**
 * Why there is no answer. `later`: the service said no for now, and nothing was changed. `lost`: nobody knows whether it did
 * what was asked. Neither means that nothing is paid.
 */
export type No = 'session' | 'route' | 'unpaid' | 'places' | 'later' | 'lost';
const meanings: Record<string, [status: number, no: No]> = {
  session: [401, 'session'],
  route: [404, 'route'],
  unpaid: [409, 'unpaid'],
  places: [409, 'places'],
};
function no(answer: Answer): No {
  const word = ours(answer) && z.object({ error: z.string() }).safeParse(answer.body).data?.error;
  if (!word || answer.status < 400) return 'lost';
  const known = Object.hasOwn(meanings, word) ? meanings[word] : undefined;
  return known?.[0] === answer.status ? known[1] : 'later';
}
const read = <T>(answer: Answer, form: z.ZodType<T>): T | No =>
  (ours(answer) && answer.status === 200 && form.safeParse(answer.body).data) || no(answer);

export const readSubscription = (answer: Answer): View | No => read<View>(answer, view);
export const readDevices = (answer: Answer): Device[] | No => {
  const said = read(answer, z.object({ devices }));
  return typeof said === 'string' ? said : said.devices;
};
/** `proof` null: this computer is none of the devices. */
export function readProof(answer: Answer): { proof: Proof | null; devices: Device[] } | No {
  const said = read(answer, proof);
  if (typeof said === 'string') return said;
  const { token, until } = said;
  if (token === null || until === null) return { proof: null, devices: said.devices };
  try {
    const text = Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8');
    const { iat, phones } = claims.parse(JSON.parse(text));
    return { proof: { token, until, lasts: until - iat * 1000, phones }, devices: said.devices };
  } catch {
    return 'lost';
  }
}
