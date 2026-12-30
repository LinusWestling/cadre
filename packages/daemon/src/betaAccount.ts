import { APP_SLUG } from '@aieditor/shared';
import { z } from 'zod';
import type { DesktopBetaHost } from './modules/remote/index.ts';

const endpoint = `https://connect.${APP_SLUG}.norrbits.com:8443/beta/v1`;
const uuid = z
  .string()
  .length(36)
  .regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
export const betaSecret = z
  .string()
  .length(43)
  .regex(/^[A-Za-z0-9_-]{43}$/);
export const betaCredentials = z.object({ account: uuid, session: betaSecret });
const ok = z.object({ ok: z.literal(true) });
const lease = z.object({ grant: betaSecret, expiresAt: z.int().positive() });

async function post(
  request: typeof fetch,
  operation: 'redeem' | 'claim' | 'grant' | 'revoke',
  secret: string,
  body: object,
  signal?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(3000);
  try {
    const response = await request(`${endpoint}/${operation}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
      body: JSON.stringify(body),
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.status === 200) return { status: 200, body: (await response.json()) as unknown };
    void response.body?.cancel().catch(() => {});
    return { status: response.status };
  } catch {
    throw Error('Connect beta account request failed.');
  }
}

export async function redeemBeta(code: string, request: typeof fetch) {
  if (!betaSecret.safeParse(code).success) throw Error('Invalid Connect beta invitation.');
  const response = await post(request, 'redeem', code, { role: 'desktop' });
  const result = betaCredentials.safeParse(response.body);
  if (!result.success) throw Error('Connect beta invitation could not be redeemed.');
  return result.data;
}

export function betaAccount(credentials: { account: string; session: string }, request: typeof fetch) {
  const result = betaCredentials.safeParse(credentials);
  if (!result.success) throw Error('Invalid Connect beta credentials.');
  const { account, session } = result.data;
  const routes = new Map<string, AbortController>();
  const revocation = (route: string) => {
    const existing = routes.get(route);
    if (existing) return existing;
    const controller = new AbortController();
    routes.set(route, controller);
    return controller;
  };
  return {
    account,
    revoked: (route) => revocation(route).signal,
    async claim(route) {
      if (!uuid.safeParse(route).success || revocation(route).signal.aborted) return false;
      const response = await post(request, 'claim', session, { route });
      if (response.status === 410) revocation(route).abort();
      if ([401, 403, 409, 410].includes(response.status)) return false;
      if (!ok.safeParse(response.body).success) throw Error('Connect beta route claim failed.');
      return true;
    },
    async grant(route, signal) {
      if (signal.aborted || !uuid.safeParse(route).success || revocation(route).signal.aborted) return null;
      const response = await post(request, 'grant', session, { route }, signal);
      if (signal.aborted || revocation(route).signal.aborted) return null;
      if (response.status === 410) revocation(route).abort();
      if ([401, 403, 409, 410].includes(response.status)) return null;
      const result = lease.safeParse(response.body);
      if (!result.success || result.data.expiresAt <= Date.now()) throw Error('Connect beta grant failed.');
      return result.data;
    },
    async revoke(route) {
      if (!uuid.safeParse(route).success) throw Error('Invalid Connect beta route.');
      const controller = revocation(route);
      if (controller.signal.aborted) return;
      const response = await post(request, 'revoke', session, { route });
      // Session loss prevents server revocation, but must not prevent local removal.
      if (response.status === 401) return;
      if (response.status !== 410 && !ok.safeParse(response.body).success)
        throw Error('Connect beta route revocation failed.');
      controller.abort();
    },
  } satisfies DesktopBetaHost['desktop'];
}
