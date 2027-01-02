import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { AccountStatus } from '@aieditor/shared';
import { expect, it, onTestFinished } from 'vitest';
import { accountDisk } from './support/accountDisk.ts';
import { accountComputer, bring, type FakeAccounts, fakeAccounts } from './support/accountService.ts';
import { fakeVault, gate } from './support/accountVault.ts';
import { eventually } from './support/eventually.ts';

/*
 * Every two things that can happen at once, in every state, on a disk that works and on one that refuses to write. Not
 * what each of them leads to, but what always holds once all of it is over.
 */
const STATES = [
  ...['idle', 'waiting', 'finishing', 'written', 'renamed', 'in'],
  ...['locked', 'locked, waiting', 'leaving', 'stuck'],
] as const;
const ACTIONS = ['sign in', 'sign out', 'cancel', 'refresh', 'browser', 'close'] as const;
type Link = { url: string; number: number };

async function run(
  service: FakeAccounts,
  disk: ReturnType<typeof accountDisk>,
  state: string,
  actions: readonly (typeof ACTIONS)[number][],
  refuses: boolean,
) {
  Object.assign(disk, { written: undefined, renamed: undefined, noWrites: undefined });
  service.requests.length = 0;
  service.sessions.clear();
  const vault = fakeVault();
  const { open } = vault;
  const issued: string[] = [];
  const held = gate();
  let holdToken = false;
  service.state.reply = async (at, real) => {
    if (at !== '/api/token' || real === 'lost') return undefined;
    const { session } = real.body as { session?: string };
    if (session) issued.push(session);
    if (holdToken) await held.pass();
    return undefined;
  };
  let c = await accountComputer(service, { vault });
  let link: Promise<Link | undefined> = Promise.resolve(undefined);
  const signIn = () => {
    link = c.call('account.signIn').then((r) => (r.ok ? (r.result as Link) : undefined));
    return link;
  };
  let answered = 0;
  const answer = async () => {
    const now = await link;
    if (now && (await bring(service.login(now.url))).status === 204) answered++;
  };
  await c.ok('account.refresh');

  /* ---------------- the state ---------------- */
  const running: Promise<unknown>[] = [];
  if (state.startsWith('locked')) {
    await c.signedIn();
    await c.stop();
    vault.open = () => Promise.reject(new Error('locked'));
    c = await accountComputer(service, { vault, dataDir: c.dataDir });
    await c.ok('account.refresh');
  }
  const onDisk = ['locked', 'locked, waiting'].includes(state) ? await c.number() : undefined;
  if (['in', 'leaving', 'stuck'].includes(state)) await c.signedIn();
  if (['waiting', 'finishing', 'written', 'renamed', 'locked, waiting'].includes(state)) await signIn();
  if (state === 'finishing') holdToken = true;
  if (state === 'written' || state === 'leaving') disk.written = held;
  if (state === 'renamed') disk.renamed = held;
  if (['finishing', 'written', 'renamed'].includes(state)) await answer();
  if (state === 'leaving') running.push(c.leave().catch(() => {}));
  if (['finishing', 'written', 'renamed', 'leaving'].includes(state)) await held.reached;
  if (state === 'stuck') {
    disk.noWrites = 'EIO';
    await c.leave().catch(() => {});
    disk.noWrites = undefined;
  }
  const before = await c.status();
  const shown = 'number' in before ? before.number : undefined;

  /* ---------------- both at once ---------------- */
  /** What somebody ended by now. It may never be `in` again. */
  const ended = new Set<number>();
  const news: Promise<[AccountStatus, Set<number>]>[] = [];
  c.bus.onAny((topic) => {
    if (topic !== 'account.changed') return;
    const by = new Set(ended);
    news.push(c.status().then((status) => [status, by]));
  });
  let closed: Promise<unknown> | undefined;
  /** The file and the number of requests when closing was over. */
  let last: unknown;
  const file = () => {
    const at = path.join(c.dataDir, 'account.json');
    return existsSync(at) ? readFileSync(at, 'utf8') : '';
  };
  let newest: Promise<number | undefined> = Promise.resolve(shown);
  const leave = (number: number | undefined) => {
    if (number === undefined) return;
    if (!closed) ended.add(number);
    return c.call('account.signOut', { number });
  };
  const does = {
    'sign in': () => {
      if (!closed && shown !== undefined && !['in', 'locked', 'locked, waiting'].includes(state))
        ended.add(shown);
      const begun = signIn();
      newest = begun.then((now) => now?.number ?? shown);
      return begun;
    },
    'sign out': () => leave(onDisk ?? shown),
    cancel: () => newest.then(leave),
    refresh: () => c.call('account.refresh'),
    browser: answer,
    close: () => {
      closed ??= c.stop().then(() => {
        last = [file(), service.requests.length];
      });
      return closed;
    },
  };
  if (refuses) disk.noWrites = 'EIO';
  for (const action of actions) running.push(Promise.resolve(does[action]()));
  held.go();
  await Promise.all(running);
  /** The session on the disk, whether or not the system opens it now. */
  const onIt = async () => {
    const { sealed } = JSON.parse(file() || '{}') as { sealed?: string | null };
    return sealed ? (JSON.parse(await open(sealed)) as { session: string }).session : undefined;
  };
  const ends = (session: string) =>
    service.requests.filter(
      (r) => r.path === '/api/session/end' && r.headers.authorization === `Bearer ${session}`,
    ).length;
  // The app gave this request up, so it never learned what came back. And what never opened it can't name.
  const unheard = state === 'finishing' && closed ? issued.at(-1) : undefined;
  const unopened = onDisk === undefined ? undefined : issued[0];
  const known = () => issued.filter((session) => session !== unheard && session !== unopened);
  const now = await eventually(
    async () => {
      const s = await c.status();
      if (s.state === 'finishing' || (s.state === 'leaving' && !s.stuck)) return false;
      if (!closed && issued.length < answered + (unopened ? 1 : 0)) return false;
      const kept = await onIt();
      const stays = (session: string) => session === kept && s.state !== 'leaving';
      return known().every((session) => stays(session) || ends(session) > 0) && s;
    },
    { what: 'a state with a way out, and each session kept or ended', intervalMs: 1, timeoutMs: 2000 },
  );

  /* ---------------- what always holds ---------------- */
  const kept = await onIt();
  for (const session of known())
    expect(ends(session), 'how often the service heard it').toBe(
      session === kept && now.state !== 'leaving' ? 0 : 1,
    );
  // What the status says is what the disk has.
  const has = now.state === 'in' || now.state === 'leaving' || (now.state === 'out' && now.why === 'locked');
  if (now.state !== 'waiting') expect(kept !== undefined, `on the disk while ${now.state}`).toBe(has);
  else if (kept) expect(kept).toBe(unopened);
  // Nobody is in again who was ended, now or in any news.
  for (const [status, by] of [...(await Promise.all(news)), [now, ended] as const])
    if (status.state === 'in') expect(by).not.toContain(status.number);
  if (closed) return expect([file(), service.requests.length]).toEqual(last);

  /* ---------------- the way out ---------------- */
  disk.noWrites = undefined;
  let left: AccountStatus = now;
  for (let i = 0; i < 2 && 'number' in left; i++) left = await c.leave(left.number);
  expect(left.state).toBe('out');
  expect(left).not.toHaveProperty('number');
  expect(JSON.parse(file() || '{}').sealed ?? null).toBeNull();
  expect(await signIn()).toBeDefined();
}

it.each(STATES.flatMap((state) => [false, true].map((refuses) => [state, refuses] as const)))(
  'AP-8.desktop: %s, whatever two things happen at once (the disk refuses: %s)',
  async (state, refuses) => {
    // One for all of them: each new one would take more of the computer's ports.
    const service = await fakeAccounts();
    const disk = accountDisk();
    onTestFinished(disk.restore);
    const wrong: string[] = [];
    for (const one of ACTIONS)
      for (const two of ACTIONS)
        await run(service, disk, state, [one, two], refuses).catch((error: Error) =>
          wrong.push(`${one} + ${two}: ${error.message}`),
        );
    expect(wrong).toEqual([]);
  },
);
