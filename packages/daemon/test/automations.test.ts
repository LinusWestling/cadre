import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type Automation,
  type AutomationInput,
  type AutomationState,
  DESKTOP_ONLY_TOPICS,
  nextAutomationTime,
} from '@aieditor/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { registerAutomations } from '../src/modules/automations/index.ts';
import { integrationProblem } from '../src/modules/automations/stored.ts';
import { registerConnectors } from '../src/modules/connectors/index.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { device, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';

const schedule: AutomationInput['schedule'] = { kind: 'interval', hours: 6, time: '09:45', day: 1 };
const stop: Array<() => Promise<void>> = [];
const notices = (t: { events: { topic: string; data: unknown }[] }) =>
  t.events.filter((e) => e.topic === 'automations.notice').map((e) => e.data);
afterEach(async () => {
  for (const close of stop.splice(0)) await close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function setup(dir?: string) {
  const t = await testContext(dir ? { dataDir: dir } : {});
  const c = registerConnectors(t.router, t.ctx);
  const newWorktree = vi.fn(async () => t.dataDir);
  const sessions = registerSessions(t.router, t.ctx, { newWorktree });
  registerAutomations(t.router, t.ctx, c, sessions.create);
  const repo = dir ? t.repos.recent()[0] : await t.repos.open(await tempDir(), true);
  if (!repo) throw Error('Missing fixture');
  const input: AutomationInput = {
    repoId: repo.id,
    name: 'Review',
    provider: 'codex',
    prompt: 'Triage',
    enabled: true,
    schedule,
  };
  const ok = async (method: string, params = {}) => {
    const r = await t.call(method, params);
    if (!r.ok) throw Error(r.error.message);
    return r.result;
  };
  const save = async (input: AutomationInput, existing?: Automation) =>
    (await ok('automations.save', { input, ...(existing ? { existing: ref(existing) } : {}) })) as Automation;
  const list = async () => (await ok('automations.list')) as AutomationState;
  const close = async () => {
    await Promise.all(t.ctx.onStop.splice(0).map((fn) => fn()));
  };
  stop.push(close);
  /** Every run so far, once none is still starting. */
  const settled = () =>
    eventually(async () => {
      const { runs } = await list();
      return runs.length && runs.every((r) => r.status !== 'starting') ? runs : undefined;
    });
  /** Reach the next due time of every schedule, as the app's timer would. */
  const runDue = async (at: number) => {
    vi.spyOn(Date, 'now').mockReturnValue(at);
    for (const fn of t.ctx.onStart) await fn({ port: 0, url: '' });
    return settled();
  };
  return { ...t, runDue, ok, input, save, list, close };
}
const ref = (j: Automation) => ({ id: j.id, revision: j.revision });
it('rolls calendar schedules forward on the local calendar and intervals by elapsed time', () => {
  const d = new Date(2026, 11, 30, 9, 45);
  expect(nextAutomationTime(schedule, +d)).toBe(+d + 21600000);
  expect(new Date(nextAutomationTime({ ...schedule, kind: 'daily' }, +d))).toEqual(
    new Date(2026, 11, 31, 9, 45),
  );
  expect(new Date(nextAutomationTime({ ...schedule, kind: 'weekly' }, +d))).toEqual(
    new Date(2027, 0, 4, 9, 45),
  );
  expect(new Date(nextAutomationTime({ ...schedule, kind: 'monthly' }, +d))).toEqual(
    new Date(2027, 0, 1, 9, 45),
  );
});
it('starts one session after downtime, respects pause and rejects stale edits', async () => {
  const t = await setup();
  const j = await t.save(t.input);
  const paused = await t.save({ ...t.input, enabled: false });
  await t.close();
  const now = j.nextAt + 72000000;
  const live = await setup(t.dataDir);
  const runs = await live.runDue(now);
  expect(runs).toMatchObject([{ automationId: j.id, status: 'started', at: now }]);
  expect((await live.list()).jobs[0]?.nextAt).toBe(now + 21600000);
  expect(live.sessions.list()).toMatchObject([{ id: runs[0]?.sessionId, title: 'Review' }]);
  // A run that starts is no news: its session shows in the sidebar and notifies like any other.
  expect(notices(live)).toEqual([]);
  const changed = await live.save({ ...live.input, name: 'Updated' }, j);
  expect(await live.call('automations.remove', ref(j))).toMatchObject({ error: { code: 'conflict' } });
  await live.ok('automations.remove', ref(changed));
  expect(await live.list()).toEqual({ jobs: [paused], runs: [] });
});

it('runs now without moving the schedule, also while the automation is off', async () => {
  const t = await setup();
  const job = await t.save({ ...t.input, enabled: false });
  const run = await t.ok('automations.run', ref(job));
  expect(run).toMatchObject({ status: 'started', sessionId: t.sessions.list()[0]?.id });
  expect((await t.list()).jobs).toEqual([job]);
  for (const method of ['list', 'save', 'run', 'remove'])
    expect(await t.call(`automations.${method}`, {}, device)).toMatchObject({ error: { code: 'forbidden' } });
  for (const topic of ['automations.changed', 'automations.notice'] as const)
    expect(DESKTOP_ONLY_TOPICS.has(topic)).toBe(true);
});

it('starts a due run as a normal session of its own repository, with every integration that is on', async () => {
  const t = await setup();
  const other = await t.repos.open(await tempDir(), true);
  for (const [name, enabled] of [
    ['sentry', true],
    ['posthog', true],
    ['figma', false],
  ])
    await t.ok('connectors.save', {
      connector: { name, enabled, transport: 'http', url: `https://${name}.invalid/mcp` },
    });
  const pick = { backend: 'codex-acp', model: 'mock-model', effort: 'high' } as const;
  const job = await t.save({ ...t.input, ...pick, repoId: other.id, name: 'Nightly', integration: 'sentry' });
  const create = vi.spyOn(t.sessions, 'create');
  const [run] = await t.runDue(job.nextAt);
  expect(create).toHaveBeenCalledTimes(1);
  const request = create.mock.calls[0]?.[0];
  expect(request).toMatchObject({ ...pick, repoId: other.id, cwd: other.path, title: 'Nightly' });
  expect(request?.prompt).toMatch(/^Triage\n\nStart with the sentry MCP server\./);
  // No scope of its own: the session gets the same servers as a new chat.
  expect(request).not.toHaveProperty('connectorScope');
  expect(await t.sessions.mcpServers?.()).toMatchObject([{ name: 'sentry' }, { name: 'posthog' }]);
  const [session] = t.sessions.list();
  expect(session).toMatchObject({ repoId: other.id, origin: 'user', title: 'Nightly' });
  expect(run?.sessionId).toBe(session?.id);
});

it('does not start while the picked integration is missing, off or has a rejected key', async () => {
  const t = await setup();
  const secret = 'secret-value';
  const fetcher = vi.fn(async () => new Response(secret, { status: 401 }));
  vi.stubGlobal('fetch', fetcher);
  const input = { ...t.input, integration: 'posthog' };
  await expect(t.save(input)).rejects.toThrow('posthog is not connected.');
  const connector = { name: 'posthog', transport: 'http', url: 'https://example.invalid/mcp' };
  await t.ok('connectors.save', {
    connector: { ...connector, enabled: false, headers: { Authorization: secret } },
  });
  await expect(t.save(input)).rejects.toThrow('posthog is off.');
  const servers = async () => (await t.ok('connectors.list')) as { revision: string; keyRejected?: true }[];
  const turn = async (enabled: boolean) =>
    t.ok('connectors.setEnabled', { name: 'posthog', enabled, revision: (await servers())[0]?.revision });
  await turn(true);
  const first = await t.save(input);
  await turn(false);
  // It can still be edited while it is on, but not be pointed at another one that does not work.
  await expect(t.save({ ...input, integration: 'linear' }, first)).rejects.toThrow(
    'linear is not connected.',
  );
  const job = await t.save({ ...input, prompt: 'Triage' }, first);
  expect(await t.ok('automations.run', ref(job))).toMatchObject({
    status: 'failed',
    problem: 'posthog is off.',
  });
  expect(fetcher).not.toHaveBeenCalled();
  await turn(true);
  expect((await servers())[0]).not.toHaveProperty('keyRejected');
  const problem = 'posthog rejected its key.';
  expect(await t.ok('automations.run', ref(job))).toMatchObject({ status: 'failed', problem });
  expect(await servers()).toMatchObject([{ keyRejected: true }]);
  expect(t.sessions.list()).toEqual([]);
  expect(notices(t)).toEqual([
    { name: 'Review', problem: 'posthog is off.' },
    { name: 'Review', problem },
  ]);
  // A server that is down is left to the agent: its other tools may be enough.
  fetcher.mockRejectedValue(new Error('offline'));
  expect(await t.ok('automations.run', ref(job))).toMatchObject({ status: 'started' });
  expect((await servers())[0]).not.toHaveProperty('keyRejected');
  // A new key is a new start.
  fetcher.mockImplementation(async () => new Response('', { status: 401 }));
  await t.ok('automations.run', ref(job));
  await t.ok('connectors.save', {
    connector: { ...connector, enabled: true, headers: { Authorization: 'new' } },
    replaces: 'posthog',
    revision: (await servers())[0]?.revision,
  });
  expect((await servers())[0]).not.toHaveProperty('keyRejected');
  expect(JSON.stringify([t.events, await t.list()])).not.toContain(secret);
});

it.each(['edit', 'remove', 'forget', 'stop', 'stop before the check'])(
  'starts one run at a time and no session after %s',
  async (interruption) => {
    const t = await setup();
    let answer: ((r: Response) => void) | undefined;
    const fetcher = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    await t.ok('connectors.save', {
      connector: {
        name: 'sentry',
        enabled: true,
        transport: 'http',
        url: 'https://example.invalid/mcp',
        headers: { Authorization: 'key' },
      },
    });
    const job = await t.save({ ...t.input, integration: 'sentry' });
    const first = t.call('automations.run', ref(job));
    if (interruption !== 'stop before the check')
      await eventually(() => fetcher.mock.calls.length || undefined);
    expect(await t.call('automations.run', ref(job))).toMatchObject({ error: { code: 'conflict' } });
    if (interruption === 'edit') await t.save(t.input, job);
    if (interruption === 'remove') await t.ok('automations.remove', ref(job));
    if (interruption === 'forget') {
      await t.repos.forget(job.repoId);
      t.bus.emit('repo.forgotten', { repoId: job.repoId });
    }
    // Closing the app does not wait for a server that never answers.
    if (interruption.startsWith('stop')) await t.close();
    expect(await first).toMatchObject({ result: { status: 'failed' } });
    answer?.(new Response('', { status: 401 }));
    expect(t.sessions.list()).toEqual([]);
    expect(notices(t)).toEqual([]);
    expect((await t.list()).runs).toHaveLength(interruption === 'remove' ? 0 : 1);
  },
);

it('skips schedules in forgotten repositories without replacing history', async () => {
  const t = await setup();
  const job = await t.save(t.input);
  await t.repos.forget(job.repoId);
  const other = await t.repos.open(await tempDir(), true);
  const marker = await t.save({ ...t.input, repoId: other.id });
  await t.runDue(job.nextAt + 5000);
  expect(await t.list()).toMatchObject({
    jobs: [job, { id: marker.id }],
    runs: [{ automationId: marker.id }],
  });
});

it('records a session that could not start as a failed run and keeps the schedule', async () => {
  const t = await setup();
  const job = await t.save(t.input);
  vi.spyOn(t.sessions, 'create').mockRejectedValue(new Error('codex-acp is disabled'));
  const problem = 'codex-acp is disabled';
  expect(await t.runDue(job.nextAt)).toMatchObject([{ status: 'failed', problem }]);
  expect((await t.list()).jobs[0]?.nextAt).toBe(job.nextAt + 21600000);
  expect(notices(t)).toEqual([{ name: 'Review', problem }]);
});

it('runs in the mode picked for the automation, else in the default', async () => {
  const t = await setup();
  await t.ctx.settings.patch({ defaultMode: 'yolo' });
  const job = await t.save(t.input);
  await t.save({ ...t.input, name: 'Careful', mode: 'ask' });
  const create = vi.spyOn(t.sessions, 'create');
  await t.runDue(job.nextAt + 5000);
  await eventually(() => create.mock.calls.length === 2);
  const [inherited, picked] = create.mock.calls.map(([request]) => request);
  // Without a mode, session.create applies the default from Settings.
  expect(inherited).not.toHaveProperty('mode');
  expect(picked).toMatchObject({ mode: 'ask' });
  expect(await t.call('automations.save', { input: { ...t.input, backend: 'claude-native' } })).toMatchObject(
    { ok: false },
  );
});

it('refuses a server that a session would skip, such as an old installer command', () => {
  const server = { name: 'shop', transport: 'stdio' as const, enabled: true, env: [], headers: [] };
  const problem = (command: string, args: string[]) =>
    integrationProblem({ integration: 'shop' }, [{ ...server, command, args }]);
  expect(problem('npx', ['-y', 'shop-mcp'])).toBeUndefined();
  expect(problem('npm', ['install', 'shop-mcp'])).toBe('shop cannot start. Check its command.');
});

it('moves automations from before D130 over: the project goes into the prompt, the token is dropped', async () => {
  const t = await setup();
  const { id, revision, nextAt } = await t.save(t.input);
  await t.close();
  const base = { ...t.input, revision, nextAt, notify: 'always' };
  const old = (id: string, source: object) => ({ ...base, id, source });
  const file = path.join(t.dataDir, 'automations.json');
  const run = { at: 1, count: 0, context: 'HTTP 401', preview: false, status: 'failed', job: { id } };
  await writeFile(
    file,
    JSON.stringify({
      jobs: [
        old(id, { kind: 'none' }),
        old('mcp', { kind: 'mcp', name: 'posthog' }),
        old('gh', { kind: 'github', project: 'acme/shop' }),
        old('se', { kind: 'sentry', project: 'acme/web' }),
      ],
      runs: [
        { ...run, id: 'failed' },
        { ...run, id: 'preview', preview: true, status: 'ready' },
        { ...run, id: 'ran', status: 'ready', sessionId: 's1' },
        { ...run, id: 'waiting', status: 'ready' },
      ],
      github: true,
      sentry: 'sentry-token',
    }),
  );
  await writeFile(
    path.join(t.dataDir, 'connectors.json'),
    JSON.stringify({
      version: 1,
      connectors: [
        {
          name: 'errors',
          enabled: false,
          automation: true,
          transport: 'http',
          url: 'https://mcp.sentry.dev/mcp',
          env: {},
          headers: {},
        },
      ],
    }),
  );
  const again = await setup(t.dataDir);
  const { jobs, runs } = await again.list();
  const kept = { ...t.input, revision, nextAt };
  expect(jobs).toEqual([
    { ...kept, id },
    { ...kept, id: 'mcp', integration: 'posthog' },
    { ...kept, id: 'gh', prompt: 'Triage\n\nLook at the open issues in the GitHub repository acme/shop.' },
    {
      ...kept,
      id: 'se',
      integration: 'errors',
      prompt: 'Triage\n\nLook at the unresolved issues in the Sentry project acme/web.',
    },
  ]);
  expect(runs).toEqual([
    { id: 'failed', at: 1, automationId: id, status: 'failed', problem: 'HTTP 401' },
    { id: 'ran', at: 1, automationId: id, status: 'started', sessionId: 's1' },
    { id: 'waiting', at: 1, automationId: id, status: 'failed', problem: 'It never started.' },
  ]);
  const [first] = jobs;
  if (!first) throw Error('Missing automation');
  await again.save({ ...t.input, name: 'Renamed' }, first);
  expect(await readFile(file, 'utf8')).not.toContain('sentry-token');
  // Moving over happens once.
  await again.close();
  const third = await setup(t.dataDir);
  expect((await third.list()).jobs[2]).toEqual(jobs[2]);
});
