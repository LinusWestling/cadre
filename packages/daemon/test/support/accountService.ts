import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, request, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AccountStatus } from '@aieditor/shared';
import { onTestFinished } from 'vitest';
import { type AccountDeps, registerAccount } from '../../src/modules/account/index.ts';
import { fakeVault } from './accountVault.ts';
import { testContext } from './context.ts';
import { eventually } from './eventually.ts';

export const DAY = 24 * 60 * 60_000;
const ticket = () => randomBytes(60).toString('base64url');
export const person = { user: 'AAECAwQFBgcICQoLDA0ODw', email: 's•••@example.test', way: 'github' };

export type Reply = { status: number; body?: unknown; type?: string } | 'lost';
export type Wire = { path: string; headers: IncomingMessage['headers']; body: Record<string, string> };
type Login = Record<'client' | 'system' | 'redirect' | 'challenge' | 'state', string>;

/** The account service's part of a sign-in, on loopback. It can misbehave on purpose. Never a deployed service. */
export async function fakeAccounts() {
  const grants = new Map<string, Login>();
  const sessions = new Set<string>();
  const requests: Wire[] = [];
  const state = {
    open: { 'cadre-desktop': ['github'], 'cadre-desktop-beta': ['github'] } as Record<string, string[]>,
    person: { ...person },
    /** Calls that the app gave up before they were answered. */
    hungUp: 0,
    /** Change, hold or lose an answer after the real work was done. Undefined keeps the real one. */
    reply: undefined as
      | ((path: string, real: Reply) => Reply | undefined | Promise<Reply | undefined>)
      | undefined,
  };
  const refuse = (status: number, error: string): Reply => ({ status, body: { error } });
  const work = (path: string, { headers, body }: Wire): Reply => {
    if (path === '/accounts.json')
      return { status: 200, body: { v: 1, help: '', moment: false, open: state.open } };
    if (headers.origin !== undefined) return refuse(403, 'origin');
    if (path === '/api/token') {
      if (Object.keys(body).sort().join() !== 'client,code,redirect,verifier') return refuse(400, 'request');
      const grant = grants.get(body.code!);
      const challenge = createHash('sha256').update(body.verifier!).digest('base64url');
      if (
        !grant ||
        grant.client !== body.client ||
        grant.redirect !== body.redirect ||
        grant.challenge !== challenge
      )
        return refuse(409, 'expired');
      grants.delete(body.code!);
      const session = ticket();
      sessions.add(session);
      return { status: 200, body: { session, ...state.person } };
    }
    const session = /^Bearer ([\w-]{80})$/.exec(headers.authorization ?? '')?.[1];
    if (!session || !sessions.has(session)) return refuse(401, 'session');
    if (path === '/api/session/end') {
      sessions.delete(session);
      return { status: 200, body: {} };
    }
    return path === '/api/account' ? { status: 200, body: state.person } : refuse(404, 'route');
  };
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let text = '';
    for await (const part of req) text += part;
    const wire = { path: req.url!, headers: req.headers, body: text ? JSON.parse(text) : {} };
    requests.push(wire);
    res.once('close', () => {
      if (!res.writableEnded) state.hungUp++;
    });
    const real = work(wire.path, wire);
    const reply = (await state.reply?.(wire.path, real)) ?? real;
    if (reply === 'lost') return void res.destroy();
    res.writeHead(reply.status, { 'Content-Type': reply.type ?? 'application/json' });
    res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? null));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  onTestFinished(close);
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    sessions,
    requests,
    state,
    close,
    asked: (path: string) => requests.filter((r) => r.path === path).length,
    /** A person finishes the whole sign-in in the browser. Returns the form that the page sends back to the app. */
    login(url: string) {
      const page = new URL(url);
      const names = [...page.searchParams.keys()].join();
      if (page.pathname !== '/login' || names !== 'client,system,redirect,challenge,state')
        throw new Error(`not the sign-in page: ${page.pathname} ${names}`);
      const login = Object.fromEntries(page.searchParams) as Login;
      if (!/^http:\/\/127\.0\.0\.1:\d{4,5}\/signed-in$/.test(login.redirect)) throw new Error('not an app');
      // The names that the service knows, and the one of the computer that runs this.
      const system = { darwin: 'macos', win32: 'windows', linux: 'linux' }[process.platform as string];
      if (!['cadre-desktop', 'cadre-desktop-beta'].includes(login.client) || login.system !== system)
        throw new Error(`unknown app: ${login.client} ${login.system}`);
      if (!/^[\w-]{43}$/.test(login.challenge) || !/^[\w-]{43}$/.test(login.state))
        throw new Error('bad form');
      const code = ticket();
      grants.set(code, login);
      return { redirect: login.redirect, code, state: login.state };
    },
  };
}
export type FakeAccounts = Awaited<ReturnType<typeof fakeAccounts>>;

export interface Call {
  method?: string;
  path?: string;
  host?: string;
  type?: string;
  body?: string;
}
/** One call to a loopback port, with exactly these headers. Status 0: nobody answers there. */
export function callPort(port: number, call: Call) {
  const { method = 'POST', path = '/signed-in', host = `127.0.0.1:${port}`, body = '' } = call;
  const type = call.type ?? 'application/x-www-form-urlencoded';
  return new Promise<{ status: number; headers: IncomingMessage['headers']; text: string }>((resolve) => {
    const nobody = () => resolve({ status: 0, headers: {}, text: '' });
    const headers = { Host: host, 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) };
    const req = request({ host: '127.0.0.1', port, method, path, headers, agent: false }, async (res) => {
      let text = '';
      try {
        for await (const part of res) text += part;
      } catch {
        return nobody();
      }
      resolve({ status: res.statusCode!, headers: res.headers, text });
    });
    req.on('error', nobody);
    req.end(body);
  });
}
type Form = { redirect: string; code: string; state: string };
export const portOf = (url: string) => Number(new URL(url).port);
/** What the browser does with the page's form. */
export const bring = ({ redirect, code, state }: Form) =>
  callPort(portOf(redirect), { body: `${new URLSearchParams({ code, state })}` });

/** One computer's requests: how many it has sent, and whether anything is still under way. */
export function countedFetch() {
  const wire = {
    sent: 0,
    open: 0,
    fetch: (async (...args) => {
      wire.sent++;
      wire.open++;
      try {
        const answer = await fetch(...args);
        return new Response(await answer.arrayBuffer(), answer);
      } finally {
        wire.open--;
      }
    }) as typeof fetch,
    /** No request without its whole answer, and nothing at the disk. Whatever the status says, nothing more comes then. */
    quiet: () =>
      eventually(
        async () => {
          await new Promise(setImmediate);
          return !wire.open && !process.getActiveResourcesInfo().some((it) => /^(FSReq|CloseReq)/.test(it));
        },
        { what: 'an end of what is under way', intervalMs: 0, timeoutMs: 2000 },
      ),
  };
  return wire;
}

interface Options extends Partial<AccountDeps> {
  dataDir?: string;
  version?: string;
}
/** A daemon's account module, connected to the fake service. */
export async function accountComputer(service: FakeAccounts, options: Options = {}) {
  const { dataDir, version, vault = fakeVault(), ...deps } = options;
  const t = await testContext({ dataDir });
  const { ctx, router, call } = t;
  if (version) ctx.config.version = version;
  const logged: string[] = [];
  const keep = (...args: unknown[]) => void logged.push(JSON.stringify(args));
  const log = { info: keep, warn: keep, error: keep, child: () => log };
  ctx.log = log;
  const stop = registerAccount(router, ctx, { vault, origin: service.origin, ...deps });
  onTestFinished(stop);
  const ok = async <T = AccountStatus>(method: string, params?: object) => {
    const r = await call(method, params);
    if (!r.ok) throw new Error(r.error.message);
    return r.result as T;
  };
  const status = () => ok('account.status');
  const until = (state: AccountStatus['state']) =>
    eventually(
      async () => {
        const s = await status();
        return s.state === state && s;
      },
      { what: state, intervalMs: 1 },
    );
  /** Which sign-in the window shows now. */
  const number = async () => {
    const now = await status();
    if (!('number' in now)) throw new Error(`nothing to end: ${JSON.stringify(now)}`);
    return now.number;
  };
  const signIn = async () => {
    await ok('account.refresh');
    return (await ok<{ url: string }>('account.signIn')).url;
  };
  // Inside the event, as early as a window could ask: news that comes before its state shows the old one here.
  const read: Promise<AccountStatus>[] = [];
  t.bus.onAny((topic) => topic === 'account.changed' && read.push(status()));
  let heard = 0;
  return {
    ...t,
    logged,
    /** What the window read each time it was told that something changed, since the last time this was asked. */
    told() {
      const since = read.slice(heard);
      heard = read.length;
      return Promise.all(since);
    },
    /** Waits until the window is told again. */
    news: () => eventually(() => read.length > heard, { what: 'news for the window', intervalMs: 1 }),
    stop,
    ok,
    status,
    until,
    number,
    /** Cancel, or Sign out: about what the window shows now, or what it showed before. That one is sent at once. */
    leave: async (about?: number) => ok('account.signOut', { number: about ?? (await number()) }),
    /** Settings is opened and Sign in pressed. */
    signIn,
    async signedIn() {
      await bring(service.login(await signIn()));
      return until('in');
    },
  };
}
