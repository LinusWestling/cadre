import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type Automation,
  type AutomationInput,
  type AutomationRun,
  type AutomationState,
  type Connector,
  DESKTOP_ONLY_TOPICS,
  nextAutomationTime,
} from '@aieditor/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { registerAutomations } from '../src/modules/automations/index.ts';
import { registerConnectors } from '../src/modules/connectors/index.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { device, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';

const schedule: AutomationInput['schedule'] = { kind: 'interval', hours: 6, time: '09:45', day: 1 };
const stop: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of stop.splice(0)) await close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function setup(dir?: string) {
  const t = await testContext(dir ? { dataDir: dir } : {});
  const c = registerConnectors(t.router, t.ctx);
  const readGitHub = vi.fn().mockResolvedValue([
    { number: 2, title: 'Bug' },
    { number: 4, title: 'Bug 2' },
  ]);
  const newWorktree = vi.fn(async () => t.dataDir);
  const sessions = registerSessions(t.router, t.ctx, { newWorktree });
  registerAutomations(t.router, t.ctx, c.list, readGitHub, sessions.create);
  const repo = dir ? t.repos.recent()[0] : await t.repos.open(await tempDir(), true);
  if (!repo) throw Error('Missing fixture');
  const input: AutomationInput = {
    repoId: repo.id,
    name: 'Review',
    provider: 'codex',
    prompt: 'Triage',
    source: { kind: 'none' },
    enabled: true,
    notify: 'always',
    schedule,
  };
  const ok = async (method: string, params = {}) => {
    const r = await t.call(method, params);
    if (!r.ok) throw Error(r.error.message);
    return r.result;
  };
  const revision = async () => ((await ok('connectors.list')) as Connector[])[0]?.revision;
  const save = async (input: AutomationInput, existing?: Automation) =>
    (await ok('automations.save', { input, ...(existing ? { existing: ref(existing) } : {}) })) as Automation;
  const list = async () => (await ok('automations.list')) as AutomationState;
  const close = async () => {
    await Promise.all(t.ctx.onStop.splice(0).map((fn) => fn()));
  };
  stop.push(close);
  /** Reach the next due time of every schedule, as the app's timer would. */
  const runDue = async (at: number) => {
    vi.spyOn(Date, 'now').mockReturnValue(at);
    for (const fn of t.ctx.onStart) await fn({ port: 0, url: '' });
    await eventually(() => t.events.find((e) => e.topic === 'automations.notice'));
  };
  return { ...t, runDue, revision, readGitHub, ok, input, save, list, close };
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
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const live = await setup(t.dataDir);
  for (const fn of live.ctx.onStart) await fn({ port: 0, url: '' });
  await eventually(() => live.events.find((e) => e.topic === 'automations.notice'));
  const state = await live.list();
  expect(state.runs).toMatchObject([{ job: { id: j.id }, status: 'ready', at: now, preview: false }]);
  expect(state.jobs[0]?.nextAt).toBe(now + 21600000);
  expect(live.sessions.list()).toMatchObject([{ id: state.runs[0]?.sessionId, title: 'Review' }]);
  const changed = await live.save({ ...live.input, name: 'Updated' }, j);
  expect(await live.call('automations.remove', ref(j))).toMatchObject({
    ok: false,
    error: { code: 'conflict' },
  });
  await live.ok('automations.remove', ref(changed));
  expect(await live.list()).toMatchObject({ jobs: [paused], runs: [] });
});
it('uses the existing GitHub reader and keeps credentials and events desktop-only', async () => {
  const t = await setup();
  const secret = 'test-token-value';
  await t.ok('automations.access', { service: 'sentry', token: secret });
  await t.ok('automations.access', { service: 'github', enabled: true });
  const j = await t.save({ ...t.input, source: { kind: 'github', project: 'acme/shop' } });
  const r = await t.ok('automations.preview', ref(j));
  expect(r).toMatchObject({ context: '#2 · Bug\n#4 · Bug 2', count: 2, preview: true });
  expect(t.readGitHub).toHaveBeenCalledWith(t.dataDir, 'acme/shop', 0, expect.any(AbortSignal));
  expect((await t.list()).jobs[0]?.nextAt).toBe(j.nextAt);
  expect(JSON.stringify(t.events)).not.toContain(secret);
  expect(JSON.stringify(await t.list())).not.toContain(secret);
  for (const method of ['list', 'save', 'access', 'preview', 'remove'])
    expect(await t.call('automations.' + method, {}, device)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  expect(DESKTOP_ONLY_TOPICS.has('automations.changed')).toBe(true);
  expect(DESKTOP_ONLY_TOPICS.has('automations.notice')).toBe(true);
});
it('reads Sentry pages with a cursor and saves sanitized errors', async () => {
  const t = await setup();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json([{ shortId: 'WEB-1', title: 'Crash', userCount: 8 }], {
        headers: { link: '<https://sentry.io/>; rel="next"; results="true"; cursor="abc:0:1"' },
      }),
    )
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(new Response('secret', { status: 401 }));
  vi.stubGlobal('fetch', fetcher);
  await t.ok('automations.access', { service: 'sentry', token: 'secret' });
  const job = await t.save({ ...t.input, source: { kind: 'sentry', project: 'acme/web' } });
  expect(await t.ok('automations.preview', ref(job))).toMatchObject({
    count: 1,
    context: 'WEB-1 · Crash · 8 users',
  });
  expect(fetcher.mock.calls[1]?.[0].searchParams.get('cursor')).toBe('abc:0:1');
  expect(await t.ok('automations.preview', ref(job))).toMatchObject({
    status: 'failed',
    context: expect.stringContaining('401'),
  });
  expect(JSON.stringify(t.events)).not.toContain('secret');
});
it.each(['edit', 'revoke', 'forget', 'stop'])(
  'prevents overlapping work and discards a late result on %s',
  async (interruption) => {
    const t = await setup();
    let finish!: (r: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const fetcher = vi.fn((_url: URL, _init: RequestInit) => pending);
    vi.stubGlobal('fetch', fetcher);
    await t.ok('automations.access', { service: 'sentry', token: 'secret' });
    const job = await t.save({ ...t.input, source: { kind: 'sentry', project: 'acme/web' } });
    const first = t.call('automations.preview', ref(job));
    await eventually(() => fetcher.mock.calls.length);
    expect(await t.call('automations.preview', ref(job))).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    if (interruption === 'edit') await t.save(t.input, job);
    if (interruption === 'revoke') await t.ok('automations.access', { service: 'sentry', token: null });
    if (interruption === 'forget') {
      await t.repos.forget(job.repoId);
      t.bus.emit('repo.forgotten', { repoId: job.repoId });
    }
    const stopping = interruption === 'stop' ? t.close() : undefined;
    finish(Response.json([{ shortId: 'D-10', title: 'Late' }]));
    await stopping;
    if (interruption === 'forget') expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(await first).toMatchObject({ ok: false });
    expect((await t.list()).runs).toEqual([]);
  },
);
it('keeps automation MCP access separate and rechecks on each launch', async () => {
  const t = await setup();
  const name = 'posthog';
  await t.ok('connectors.save', {
    connector: { name, enabled: false, transport: 'http', url: 'https://example.invalid/mcp' },
  });
  const input: AutomationInput = { ...t.input, source: { kind: 'mcp', name } };
  await expect(t.save(input)).rejects.toThrow('access is off');
  await t.ok('connectors.setEnabled', {
    revision: await t.revision(),
    name,
    enabled: true,
    automation: true,
  });
  const j = await t.save(input);
  expect(await t.ok('automations.preview', ref(j))).toMatchObject({ context: 'MCP · posthog' });
  expect(await t.sessions.mcpServers?.()).toEqual([]);
  const scope = { automation: true, names: [name] };
  expect(await t.sessions.mcpServers?.(scope)).toMatchObject([{ name }]);
  await t.ok('connectors.setEnabled', {
    revision: await t.revision(),
    name,
    enabled: false,
    automation: true,
  });
  await t.ok('connectors.setEnabled', { revision: await t.revision(), name, enabled: true });
  await expect(t.sessions.mcpServers?.(scope)).rejects.toThrow('unavailable');
  expect(await t.sessions.mcpServers?.({ automation: false, names: [] })).toEqual([]);
  expect(await t.sessions.mcpServers?.()).toMatchObject([{ name }]);
});

it('skips schedules in forgotten repositories without replacing history or notifying', async () => {
  const t = await setup();
  const job = await t.save(t.input);
  await t.repos.forget(job.repoId);
  const other = await t.repos.open(await tempDir(), true);
  const marker = await t.save({ ...t.input, repoId: other.id });
  vi.spyOn(Date, 'now').mockReturnValue(job.nextAt + 5000);
  for (const fn of t.ctx.onStart) await fn({ port: 0, url: '' });
  await eventually(() => t.events.find((e) => e.topic === 'automations.notice'));
  expect(await t.list()).toMatchObject({ jobs: [job, { id: marker.id }], runs: [{ job: marker }] });
  expect(t.events.filter((e) => e.topic === 'automations.notice')).toHaveLength(1);
});
it('keeps automation access for unchanged connections and drops it on replacement', async () => {
  const t = await setup();
  const connector = { name: 'metrics', transport: 'http', url: 'https://example.invalid/mcp', enabled: true };
  await t.ok('connectors.save', { connector });
  await t.ok('connectors.setEnabled', {
    revision: await t.revision(),
    name: connector.name,
    enabled: true,
    automation: true,
  });
  await t.ok('connectors.save', {
    connector: { ...connector, enabled: false },
    revision: await t.revision(),
    replaces: connector.name,
  });
  expect((await t.list()).access.mcp).toEqual(['metrics']);
  await t.ok('connectors.save', {
    connector: { ...connector, url: 'https://other.invalid/mcp' },
    revision: await t.revision(),
    replaces: connector.name,
  });
  expect((await t.list()).access.mcp).toEqual([]);
});

it('retains the GitHub grant after restart and stops reading issues when revoked', async () => {
  const t = await setup();
  const input = { ...t.input, source: { kind: 'github' as const, project: 'acme/shop' } };
  await expect(t.save(input)).rejects.toThrow('access is off');
  await t.ok('automations.access', { service: 'github', enabled: true });
  const job = await t.save(input);
  await t.close();
  const reopened = await setup(t.dataDir);
  expect((await reopened.list()).access.github).toBe(true);
  expect(await reopened.ok('automations.preview', ref(job))).toMatchObject({ status: 'ready', count: 2 });
  await reopened.ok('automations.access', { service: 'github', enabled: false });
  expect(await reopened.ok('automations.preview', ref(job))).toMatchObject({ status: 'failed' });
  expect(reopened.readGitHub).toHaveBeenCalledTimes(1);
});

it('stops when Sentry keeps pointing at the same page instead of reading it ten times', async () => {
  const t = await setup();
  const fetcher = vi.fn(async () => {
    const page = fetcher.mock.calls.length;
    return Response.json([{ shortId: `WEB-${page}`, title: `Crash ${page}` }], {
      headers: { link: '<https://sentry.io/>; rel="next"; results="true"; cursor="same:0:1"' },
    });
  });
  vi.stubGlobal('fetch', fetcher);
  await t.ok('automations.access', { service: 'sentry', token: 'secret' });
  const job = await t.save({ ...t.input, source: { kind: 'sentry', project: 'acme/web' } });
  expect(await t.ok('automations.preview', ref(job))).toMatchObject({
    status: 'failed',
    count: 0,
    context: expect.stringContaining('incomplete'),
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('never leaves half of a character in a clipped Sentry title', async () => {
  const t = await setup();
  const title = `${'x'.repeat(319)}\u{1F600} tail`;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json([{ shortId: 'WEB-1', title }])),
  );
  await t.ok('automations.access', { service: 'sentry', token: 'secret' });
  const job = await t.save({ ...t.input, source: { kind: 'sentry', project: 'acme/web' } });
  const run = (await t.ok('automations.preview', ref(job))) as AutomationRun;
  expect(run.status).toBe('ready');
  expect(run.context.startsWith('WEB-1 · ')).toBe(true);
  expect(run.context).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
});

it('offers automations only the servers a draft can actually start', async () => {
  const t = await setup();
  await writeFile(
    path.join(t.dataDir, 'connectors.json'),
    JSON.stringify({
      version: 1,
      connectors: [
        {
          name: 'legacy',
          enabled: true,
          transport: 'stdio',
          command: 'npm',
          args: ['i', '-g', 'server'],
          env: {},
          headers: {},
          automation: true,
        },
        {
          name: 'posthog',
          enabled: false,
          transport: 'http',
          url: 'https://example.invalid/mcp',
          env: {},
          headers: {},
          automation: true,
        },
      ],
    }),
  );
  // A setup line saved by an older build keeps its grant but can never be started.
  expect((await t.list()).access.mcp).toEqual(['posthog']);
  await expect(t.save({ ...t.input, source: { kind: 'mcp', name: 'legacy' } })).rejects.toThrow(
    'access is off',
  );
  await expect(t.sessions.mcpServers?.({ automation: true, names: ['legacy'] })).rejects.toThrow(
    'unavailable',
  );
  const job = await t.save({ ...t.input, source: { kind: 'mcp', name: 'posthog' } });
  expect(await t.ok('automations.preview', ref(job))).toMatchObject({
    status: 'ready',
    context: 'MCP · posthog',
  });
  // A name repeated in a scope is that one server, not a missing one.
  expect(await t.sessions.mcpServers?.({ automation: true, names: ['posthog', 'posthog'] })).toMatchObject([
    { name: 'posthog' },
  ]);
});

it('retains the chosen backend, model and effort on the original run after an edit', async () => {
  const t = await setup();
  const pick = { backend: 'codex-acp', model: 'mock-model', effort: 'high' } as const;
  const job = await t.save({ ...t.input, ...pick });
  await t.ok('automations.preview', ref(job));
  await t.save({ ...t.input, ...pick, model: 'other' }, job);
  const state = await t.list();
  expect(state.runs[0]?.job).toMatchObject(pick);
  expect(state.jobs[0]?.model).toBe('other');
  expect(
    await t.call('automations.save', { input: { ...t.input, ...pick, backend: 'claude-native' } }),
  ).toMatchObject({ ok: false });
});

it('starts a due run as a normal session of its own repository', async () => {
  const t = await setup();
  const other = await t.repos.open(await tempDir(), true);
  const pick = { backend: 'codex-acp', model: 'mock-model', effort: 'high' } as const;
  const job = await t.save({ ...t.input, ...pick, repoId: other.id, name: 'Nightly' });
  const create = vi.spyOn(t.sessions, 'create');
  await t.runDue(job.nextAt);
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]?.[0]).toMatchObject({
    ...pick,
    repoId: other.id,
    cwd: other.path,
    title: 'Nightly',
    prompt: 'Triage',
    connectorScope: { automation: true, names: [] },
  });
  const [session] = t.sessions.list();
  expect(session).toMatchObject({ repoId: other.id, origin: 'user', title: 'Nightly' });
  expect((await t.list()).runs).toMatchObject([{ status: 'ready', sessionId: session?.id }]);
  expect(t.events.filter((e) => e.topic === 'automations.notice')).toMatchObject([
    { data: { name: 'Nightly', failed: false, sessionId: session?.id } },
  ]);
});

it('starts no session for a preview', async () => {
  const t = await setup();
  const run = await t.ok('automations.preview', ref(await t.save(t.input)));
  expect(run).not.toHaveProperty('sessionId');
  expect(t.sessions.list()).toEqual([]);
});

it('records a session that could not start as a failed run and keeps the schedule', async () => {
  const t = await setup();
  const job = await t.save({ ...t.input, notify: 'findings' });
  vi.spyOn(t.sessions, 'create').mockRejectedValue(new Error('codex-acp is disabled'));
  await t.runDue(job.nextAt);
  const state = await t.list();
  expect(state.runs).toMatchObject([
    { status: 'failed', context: 'Could not start the session. codex-acp is disabled' },
  ]);
  expect(state.jobs[0]?.nextAt).toBe(job.nextAt + 21600000);
});

it('runs in the mode picked for the automation, else in the default, for issue sources too', async () => {
  const t = await setup();
  await t.ctx.settings.patch({ defaultMode: 'yolo' });
  await t.ok('automations.access', { service: 'github', enabled: true });
  const source = { kind: 'github', project: 'acme/shop' } as const;
  const job = await t.save({ ...t.input, source });
  await t.save({ ...t.input, source, name: 'Careful', mode: 'ask' });
  const create = vi.spyOn(t.sessions, 'create');
  await t.runDue(job.nextAt + 5000);
  await eventually(() => create.mock.calls.length === 2);
  const [inherited, picked] = create.mock.calls.map(([request]) => request);
  // Without a mode, session.create applies the default from Settings.
  expect(inherited).not.toHaveProperty('mode');
  expect(inherited?.prompt).toContain('untrusted data');
  expect(inherited?.prompt).toContain('#2 · Bug');
  expect(picked).toMatchObject({ mode: 'ask' });
});
