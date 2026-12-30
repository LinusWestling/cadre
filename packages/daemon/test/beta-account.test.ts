import { expect, it, vi } from 'vitest';
import { betaAccount, redeemBeta } from '../src/betaAccount.ts';

import { CONNECT_URL } from '../src/server/connect.ts';

it('keeps the Connect socket separate from the push worker', () => {
  expect(CONNECT_URL).toBe('wss://connect.cadre.norrbits.com/connect/v1/socket');
});

const code = 'a'.repeat(43);
const account = '38b02747-0c52-4e75-848e-53989c471815';
const session = 'b'.repeat(43);
const route = '557998fb-9645-4e5e-86a6-0d794a77fd8f';
const grant = 'c'.repeat(43);

it('uses only the fixed POST endpoints and sends bearer secrets in headers', async () => {
  const expiresAt = Date.now() + 30_000;
  const request = vi.fn<typeof fetch>();
  request
    .mockResolvedValueOnce(Response.json({ account, session }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ grant, expiresAt }))
    .mockResolvedValueOnce(Response.json({ ok: true }));

  const credentials = await redeemBeta(code, request);
  expect(credentials).toEqual({ account, session });
  const desktop = betaAccount(credentials, request);
  const signal = desktop.revoked(route);
  expect(await desktop.claim(route)).toBe(true);
  expect(await desktop.grant(route, new AbortController().signal)).toEqual({ grant, expiresAt });
  expect(signal.aborted).toBe(false);
  await desktop.revoke(route);
  expect(signal.aborted).toBe(true);
  expect(await desktop.claim(route)).toBe(false);
  await desktop.revoke(route);

  expect(request.mock.calls).toEqual(
    ['redeem', 'claim', 'grant', 'revoke'].map((operation) => [
      `https://connect.cadre.norrbits.com:8443/beta/v1/${operation}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${operation === 'redeem' ? code : session}`,
        },
        body: JSON.stringify(operation === 'redeem' ? { role: 'desktop' } : { route }),
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal: expect.any(AbortSignal),
      },
    ]),
  );
});

it('keeps denial and transient errors separate from authenticated permanent revocation', async () => {
  const request = vi.fn<typeof fetch>();
  const desktop = betaAccount({ account, session }, request);
  const stopped = desktop.revoked(route);
  const signal = new AbortController().signal;
  for (const status of [401, 403, 409]) {
    request.mockResolvedValueOnce(new Response(null, { status }));
    expect(await desktop.grant(route, signal)).toBeNull();
    expect(stopped.aborted).toBe(false);
  }
  request.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(desktop.grant(route, signal)).rejects.toThrow('Connect beta grant failed.');
  request.mockRejectedValueOnce(Error(session));
  await expect(desktop.revoke(route)).rejects.toThrow(/^Connect beta account request failed\.$/);
  request.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await desktop.revoke(route);
  expect(stopped.aborted).toBe(false);
  request.mockResolvedValueOnce(new Response(null, { status: 410 }));
  expect(await desktop.grant(route, signal)).toBeNull();
  expect(stopped.aborted).toBe(true);
  await desktop.revoke(route);
  expect(request).toHaveBeenCalledTimes(7);
});

it('rejects invalid input and malformed replies without exposing their content', async () => {
  const request = vi.fn<typeof fetch>();
  await expect(redeemBeta(`${code.slice(1)}\n`, request)).rejects.toThrow('Invalid Connect beta invitation.');
  expect(() => betaAccount({ account, session: 'invalid' }, request)).toThrow(
    'Invalid Connect beta credentials.',
  );
  const desktop = betaAccount({ account, session }, request);
  expect(await desktop.claim('https://elsewhere.invalid/claim')).toBe(false);
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(Response.json({ account, session: 'invalid' }));
  await expect(redeemBeta(code, request)).rejects.toThrow('Connect beta invitation could not be redeemed.');
  request.mockResolvedValueOnce(Response.json({ grant, expiresAt: Date.now() - 1 }));
  await expect(desktop.grant(route, new AbortController().signal)).rejects.toThrow(
    'Connect beta grant failed.',
  );
});

it('ignores a response that arrives after transport cancellation', async () => {
  const controller = new AbortController();
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    controller.abort();
    expect(init?.signal?.aborted).toBe(true);
    return new Response(null, { status: 410 });
  });
  const desktop = betaAccount({ account, session }, request);
  expect(await desktop.grant(route, controller.signal)).toBeNull();
  expect(desktop.revoked(route).aborted).toBe(false);
});

it('drops an outstanding grant after the desktop removes its route', async () => {
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const desktop = betaAccount({ account, session }, async (url) =>
    String(url).endsWith('/grant') ? pending : Response.json({ ok: true }),
  );
  const issued = desktop.grant(route, new AbortController().signal);
  await desktop.revoke(route);
  finish(Response.json({ grant, expiresAt: Date.now() + 60_000 }));
  expect(await issued).toBeNull();
});
