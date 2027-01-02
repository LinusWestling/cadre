import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { AccountStatus } from '@aieditor/shared';
import { expect, it, onTestFinished } from 'vitest';
import { accountDisk } from './support/accountDisk.ts';
import {
  accountComputer,
  bring,
  countedFetch,
  DAY,
  type FakeAccounts,
  fakeAccounts,
} from './support/accountService.ts';
import { fakeVault, type Gate, gate } from './support/accountVault.ts';
import { soon } from './support/eventually.ts';

/*
 * Every two things that can happen at once, in every state, on a disk that works and on one that refuses to write, for a
 * while or for good. The second begins when the first is as far as it gets alone. What each of them has to lead to follows
 * from what was pressed and from what is on the disk, and never from what the status says.
 */
/** With what the window shows then. */
const STATES = {
  ...{ idle: 'out', waiting: 'waiting', finishing: 'finishing', written: 'finishing', renamed: 'finishing' },
  ...{ in: 'in', locked: 'out', 'locked, waiting': 'waiting', leaving: 'leaving', stuck: 'leaving' },
  'stuck, written': 'leaving',
} as const;
type State = keyof typeof STATES;
const ACTIONS = ['sign in', 'sign out', 'cancel', 'refresh', 'browser', 'close'] as const;
type Action = (typeof ACTIONS)[number];
type Link = { url: string; number: number };
const UNSAVED = 'could not be saved';

/** Returns what there was when the app closed, and what there is whenever somebody asks. */
async function run(
  service: FakeAccounts,
  disk: ReturnType<typeof accountDisk>,
  state: State,
  [one, two]: readonly [Action, Action],
  refusals: number,
  /** Hold what the state is about, and the first press. */
  [held, mid, also]: [Gate, Gate, Gate],
) {
  Object.assign(disk, { written: undefined, renamed: undefined, noWrites: undefined });
  disk.brokenWrites = Number.POSITIVE_INFINITY;
  const has = (...states: State[]) => states.includes(state);
  const vault = fakeVault();
  const { open } = vault;
  const clock = { now: 20_000 * DAY };
  const wire = countedFetch();
  const deps = { vault, fetch: wire.fetch, now: () => clock.now };
  let c = await accountComputer(service, deps);

  const replies: Record<string, Gate> = {};
  /** The newest link, and whether the browser brought its answer. */
  let link: Link | undefined;
  let used = false;
  /** Which sign-in each session came from. */
  const owner = new Map<string, number>();
  service.state.reply = async (at, real) => {
    const { session } = (real === 'lost' ? {} : real.body) as { session?: string };
    if (at === '/api/token' && session) owner.set(session, link!.number);
    await replies[at]?.pass();
    return undefined;
  };
  const answer = async () => {
    const taken = (await bring(service.login(link!.url))).status === 204;
    used ||= taken;
    return taken;
  };
  const file = () => {
    const at = path.join(c.dataDir, 'account.json');
    return existsSync(at) ? readFileSync(at, 'utf8') : '{}';
  };
  /** The sign-in that the disk has now, whether or not the system opens it. */
  const saved = async () => {
    const { sealed } = JSON.parse(file()) as { sealed?: string | null };
    return sealed ? owner.get(JSON.parse(await open(sealed)).session)! : undefined;
  };

  /* ---------------- the state ---------------- */
  const running: Promise<unknown>[] = [];
  /** What somebody ended by now. */
  const ended = new Set<number>();
  /** What is saved and does not open. */
  let old: number | undefined;
  await c.ok('account.refresh');
  const begin = async () => {
    link = await c.ok<Link>('account.signIn');
  };
  const locked = has('locked', 'locked, waiting', 'stuck, written');
  if (!has('idle')) await begin();
  if (locked || has('in', 'leaving', 'stuck')) {
    await answer();
    await c.until('in');
  }
  if (locked) {
    await c.stop();
    vault.open = () => Promise.reject(new Error('locked'));
    c = await accountComputer(service, { ...deps, dataDir: c.dataDir });
    old = await c.number();
    for (const session of owner.keys()) owner.set(session, old);
    [link, used] = [undefined, false];
    if (!has('locked')) await begin();
  }
  if (has('stuck', 'stuck, written')) {
    const number = old ?? link!.number;
    ended.add(number);
    disk.noWrites = 'EIO';
    await expect(c.leave(number)).rejects.toThrow(UNSAVED);
    disk.noWrites = undefined;
  }
  /** The disk holds the turn of whatever is pressed. */
  const queued = has('written', 'renamed', 'leaving', 'stuck, written');
  if (has('finishing')) replies['/api/token'] = held;
  if (queued) disk[has('renamed') ? 'renamed' : 'written'] = held;
  if (has('finishing', 'written', 'renamed', 'stuck, written')) await answer();
  if (has('leaving')) {
    ended.add(link!.number);
    running.push(c.leave(link!.number).catch(() => {}));
  }
  if (queued || has('finishing')) await soon(held.reached, state);
  const before = await c.status();
  expect(before.state).toBe(STATES[state]);

  /* ---------------- both at once ---------------- */
  const news: Promise<[AccountStatus, number | undefined, Set<number>]>[] = [];
  c.bus.onAny((topic) => {
    if (topic === 'account.changed') news.push(Promise.all([c.status(), saved(), new Set(ended)]));
  });
  let closed: Promise<void> | undefined;
  let released = false;
  let signIns = 0;
  /** Something was pressed that tries a removal again. */
  let tried = false;
  const saving = used && queued ? link!.number : undefined;
  const said = (r: Awaited<ReturnType<typeof c.call>>) => (r.ok ? 'done' : r.error.message);
  const leave = async (number: number | undefined) => {
    if (number === undefined) return;
    const [late, first, beingSaved] = [closed, !ended.has(number), number === saving && !released];
    const shown = c.status();
    if (!late) ended.add(number);
    const r = await c.call('account.signOut', { number });
    const here = first || beingSaved || ((await shown) as { number?: number }).number === number;
    const stays = (await saved()) === number;
    expect(said(r), 'Sign out').toContain(late ? 'is closing' : !here ? 'is over' : stays ? UNSAVED : 'done');
  };
  const does: Record<Action, () => Promise<unknown>> = {
    async 'sign in'() {
      const [late, mine] = [closed, ++signIns];
      const somebody = has('in') && !ended.has(link!.number);
      if (link && !late && !somebody) ended.add(link.number);
      const leaves = new Set(ended);
      const r = await c.call('account.signIn');
      const stays = leaves.has((await saved()) ?? 0);
      const over = closed || mine !== signIns ? 'was cancelled' : 'done';
      const why = late ? 'is closing' : somebody ? 'Somebody is signed in' : stays ? UNSAVED : over;
      expect(said(r), 'Sign in').toContain(why);
      if (r.ok) [link, used] = [r.result as Link, false];
    },
    // About what is saved, and about the newest one.
    'sign out': () => leave(old ?? link?.number),
    cancel: () => leave(link?.number ?? old),
    refresh: () => c.ok('account.refresh'),
    async browser() {
      if (!link) return;
      const takes = !used && !ended.has(link.number) && !closed;
      expect(await answer(), 'the app takes the answer').toBe(takes);
      if (takes && one === 'browser') await mid.reached;
    },
    close: () => (closed ??= c.stop()),
  };
  const press = (action: Action) => {
    tried ||= !closed && action !== 'browser' && action !== 'close';
    const pressed = does[action]();
    running.push(pressed);
    // It counts below, where all of them are waited for.
    pressed.catch(() => {});
    return pressed;
  };
  clock.now += DAY;
  if (refusals) Object.assign(disk, { noWrites: 'EIO', brokenWrites: refusals });
  const removes = one === 'sign out' || one === 'cancel';
  const brings = one === 'browser' && link && !used;
  if (one === 'sign in') vault.checking = mid;
  if (removes) disk.written = mid;
  if (brings) replies['/api/token'] = mid;
  if (one === 'refresh') Object.assign(replies, { '/accounts.json': mid, '/api/account': also });
  const first = press(one);
  const far = Promise.all([mid.reached, one === 'refresh' && has('in') && also.reached]);
  if (one === 'browser' || (one !== 'close' && !queued))
    await soon(Promise.race([first, far]), `${one} under way`);
  const go = () => {
    released = true;
    for (const { go } of [held, mid, also]) go();
  };
  // The window can't name or answer a sign-in before its link is there.
  if (one === 'sign in' && (two === 'cancel' || two === 'browser')) {
    go();
    await soon(first, 'the link');
  }
  press(two);
  /** The app gave this request up, so it never learned what came back. */
  const unheard = closed && (has('finishing') || brings) ? link!.number : undefined;
  const last = () => `${wire.sent} requests, ${file()}`;
  let end = '';
  if (closed) {
    // Closing waits for the disk only. Everything else lets go after it, and changes nothing any more.
    if (queued) held.go();
    if (removes) mid.go();
    await soon(closed, 'the end of closing');
    end = last();
  }
  go();
  await soon(Promise.all(running), 'an answer to each press');
  await wire.quiet(() => disk.busy(c.dataDir));

  /* ---------------- what it came to ---------------- */
  const now = await c.status();
  const kept = await saved();
  const goes = (number: number | undefined) => number !== undefined && !ended.has(number);
  const arrives = used && goes(link!.number) && link!.number !== unheard ? link!.number : undefined;
  const stays = goes(old) ? old : has('stuck') && !tried ? link!.number : undefined;
  if (!refusals || (arrives && has('in', 'renamed'))) expect(kept, 'on the disk').toBe(arrives ?? stays);
  for (const [session, number] of owner) {
    const heard = service.requests.filter(
      (r) => r.path === '/api/session/end' && r.headers.authorization === `Bearer ${session}`,
    );
    // What never opened, or never arrived, can't be named.
    const silent = number === old || number === unheard || (number === kept && goes(number));
    expect(heard.length, 'how often the service heard that it ended').toBe(silent ? 0 : 1);
  }
  const is = (is: object) => expect(now).toEqual(expect.objectContaining(is));
  if (kept && ended.has(kept)) is({ state: 'leaving', number: kept, stuck: true });
  else if (kept && kept !== old) is({ state: 'in', number: kept });
  else if (!used && !closed && goes(link?.number)) is({ state: 'waiting', ...link });
  else if (kept) is({ state: 'out', why: 'locked', number: kept });
  else expect([now.state, 'number' in now]).toEqual(['out', false]);
  const told = await Promise.all(news);
  for (const [status, onDisk, by] of told) {
    if (status.state === 'in') expect(by, 'in again').not.toContain(status.number);
    if (onDisk && by.has(onDisk)) expect(status).toMatchObject({ state: 'leaving', number: onDisk });
  }
  if (closed) expect(last(), 'after closing').toBe(end);
  else {
    expect(now, 'the last news').toEqual(told.at(-1)?.[0] ?? before);
    /* ---------------- the way out ---------------- */
    disk.noWrites = undefined;
    let left = now;
    for (let i = 0; i < 2 && 'number' in left; i++) left = await c.leave(left.number);
    expect([left.state, 'number' in left, await saved()]).toEqual(['out', false, undefined]);
    await c.ok('account.signIn');
    await c.stop();
    end = last();
  }
  return { end, last };
}

// Small groups: each calls some closed ports, and a system can take half a second to refuse one.
const states = Object.keys(STATES) as State[];
it.each([0, 1, 2, Number.POSITIVE_INFINITY].flatMap((n) => states.map((it) => [it, n] as const)))(
  'AP-8.desktop: %s, whatever two things happen at once (refusals of the disk: %s)',
  async (state, refusals) => {
    // One for all of a group: each new one would take more of the computer's ports.
    const service = await fakeAccounts();
    const disk = accountDisk();
    onTestFinished(disk.restore);
    const wrong: string[] = [];
    const late: (() => unknown)[] = [];
    for (const one of ACTIONS)
      for (const two of ACTIONS) {
        const not = (why: string) => wrong.push(`${one} + ${two}: ${why}`);
        const holds: [Gate, Gate, Gate] = [gate(), gate(), gate()];
        await run(service, disk, state, [one, two], refusals, holds).then(
          ({ end, last }) => late.push(() => last() === end || not('something came long after closing')),
          (e: Error) => not(e.message),
        );
        // After a failure too, so that nothing of it hangs on.
        for (const hold of holds) hold.go();
      }
    await new Promise((resolve) => setTimeout(resolve, 60));
    for (const check of late) check();
    expect(wrong).toEqual([]);
  },
);
