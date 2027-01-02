import { isConnectCredential, type ParsedParams } from '@aieditor/shared';
import { z } from 'zod';
import { CONNECT_ORIGIN } from '../../server/connect.ts';

const TIMEOUT_MS = 10_000;
/** Every reply is a few hundred bytes. The relay is not trusted to keep to that. */
const REPLY_BYTES = 4096;

const credential = z.string().refine(isConnectCredential);
const route = z.uuidv4();
const ok = z.object({ ok: z.literal(true) });
const account = z.object({ session: credential, recovery: credential });
const invited = z.object({ route, expiresAt: z.int().positive() });
const joined = z.union([
  z.object({
    peer: z.string().regex(/^12D3KooW[1-9A-HJ-NP-Za-km-z]{44}$/),
    mac: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }),
  z.strictObject({ peer: z.undefined().optional() }),
]);
/** A grant can open a socket for this long, by the relay's clock. */
const DIAL_MS = 2 * 60_000;
const lease = z
  .object({
    grant: credential,
    lifetime: z
      .int()
      .min(60_000)
      .max(7 * 24 * 60 * 60_000),
    expiresAt: z.int().min(DIAL_MS).optional().catch(undefined),
  })
  .transform(({ expiresAt, ...rest }) => ({
    ...rest,
    ...(expiresAt ? { madeAt: expiresAt - DIAL_MS } : {}),
  }));
const renewed = z.object({ expiresAt: z.int().positive() }).transform(({ expiresAt }) => expiresAt);
const plan = z.object({
  access: z.enum(['free', 'active', 'inactive', 'pending', 'unavailable']),
  until: z.int().positive().optional(),
  // A store this version does not know is no reason to lose the rest of the answer.
  store: z.enum(['app_store', 'play_store', 'rc_billing']).optional().catch(undefined),
  needs: z.literal('account').optional().catch(undefined),
});
const entitled = z.object({ until: z.int().positive(), phones: z.int().nonnegative() });
const checkout = z.object({ url: z.string().max(2048).refine(isCheckoutUrl) });

/** The only page the app opens for a payment. */
export function isCheckoutUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' && url.host === 'pay.rev.cat' && url.username === '' && url.password === ''
    );
  } catch {
    return false;
  }
}

/** Status only: 0 when the relay could not be reached or did not answer as agreed. Never carries a reply. */
export class RelayFailure extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Connect request failed (${status || 'no answer'}).`);
    this.status = status;
  }
}
export const relayStatus = (error: unknown): number => (error instanceof RelayFailure ? error.status : 0);

async function bounded(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new RelayFailure(0);
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > REPLY_BYTES) {
      void reader.cancel().catch(() => {});
      throw new RelayFailure(0);
    }
    parts.push(value);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

/** The account side of the relay (apps/connect/PROTOCOL.md in the backend repository). No state, no logs. */
export class ConnectRelay {
  readonly #request: typeof fetch;
  readonly #origin: string;
  constructor(request: typeof fetch, origin = CONNECT_ORIGIN) {
    this.#request = request;
    this.#origin = origin;
  }

  async #post<T>(
    operation: string,
    bearer: string | null,
    body: object,
    reply: z.ZodType<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    try {
      const response = await this.#request(`${this.#origin}/v2/${operation}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
        body: JSON.stringify(body),
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => {});
        throw new RelayFailure(response.status);
      }
      return reply.parse(await bounded(response));
    } catch (error) {
      // A network error can name the address, a parse error the content. Neither leaves this file.
      throw error instanceof RelayFailure ? error : new RelayFailure(0);
    }
  }

  register = () => this.#post('register', null, {}, account);
  recover = (code: string) => this.#post('recover', code, {}, account);
  invite = (session: string, join: string) => this.#post('invite', session, { join }, invited);
  route = (session: string, id: string, signal: AbortSignal) =>
    this.#post('route', session, { route: id }, joined, signal);
  confirm = (session: string, id: string, signal: AbortSignal) =>
    this.#post('confirm', session, { route: id }, ok, signal);
  grant = (session: string, id: string, signal: AbortSignal) =>
    this.#post('grant', session, { route: id }, lease, signal);
  renew = (session: string, id: string, signal: AbortSignal) =>
    this.#post('renew', session, { route: id }, renewed, signal);
  revoke = (session: string, id: string) => this.#post('revoke', session, { route: id }, ok);
  remove = (session: string) => this.#post('remove', session, {}, ok);
  plan = (session: string) => this.#post('plan', session, {}, plan);
  /** `token`: what the account service signed for this computer. `routes`: the phones that it lets through. */
  entitle = (session: string, token: string, routes: string[]) =>
    this.#post('entitle', session, { token, routes }, entitled);
  checkout = (session: string, choice: ParsedParams<'connect.checkout'>) =>
    this.#post('checkout', session, choice, checkout);
}
