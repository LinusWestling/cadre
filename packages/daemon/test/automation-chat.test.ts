import { type AutomationState, DESKTOP_ONLY_TOPICS } from '@aieditor/shared';
import { afterEach, expect, it } from 'vitest';
import { registerAutomations } from '../src/modules/automations/index.ts';
import { registerConnectors } from '../src/modules/connectors/index.ts';
import { registerHub } from '../src/modules/hub/index.ts';
import { createWorktreeService } from '../src/modules/worktrees/index.ts';
import { device, testContext } from './support/context.ts';
import { tempDir } from './support/tmp.ts';

const stop: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const close of stop.splice(0)) await close();
});

const draft = {
  name: 'Weekly security check',
  prompt: 'List the open code scanning alerts.',
  schedule: { every: 'week', weekday: 'Tuesday', time: '09:30' },
  provider: 'codex',
  mode: 'ask',
};

async function setup() {
  const t = await testContext();
  const connectors = registerConnectors(t.router, t.ctx);
  const automations = registerAutomations(
    t.router,
    t.ctx,
    connectors.list,
    async () => [],
    async () => {
      throw new Error('No run is due in these tests');
    },
  );
  const { service } = registerHub(t.router, t.ctx, {
    worktrees: createWorktreeService(t.ctx),
    proposeConnector: connectors.propose,
    automations,
  });
  stop.push(() => Promise.all(t.ctx.onStop.splice(0).map((fn) => fn())));
  const repo = await t.repos.open(await tempDir(), true);
  const chat = () => t.sessions.create({ repoId: repo.id, cwd: t.dataDir, provider: 'codex', mode: 'yolo' });
  const { id: sessionId } = await chat();
  const ok = async (method: string, params = {}) => {
    const r = await t.call(method, params);
    if (!r.ok) throw Error(r.error.message);
    return r.result;
  };
  return {
    ...t,
    chat,
    repo,
    ok,
    sessionId,
    create: (input: unknown, from = sessionId) => service.callTool(from, 'create_automation', input),
    overview: () => service.callTool(sessionId, 'list_automations', {}),
    jobs: async () => ((await ok('automations.list')) as AutomationState).jobs,
  };
}

it('schedules nothing until the user creates the draft on the desktop, even from a Yolo chat', async () => {
  const t = await setup();
  const { request_id: id, status, needs } = await t.create(draft);
  expect({ status, needs }).toEqual({ status: 'pending_desktop_review', needs: [] });
  expect(await t.jobs()).toEqual([]);

  const input = {
    name: draft.name,
    prompt: draft.prompt,
    provider: 'codex',
    mode: 'ask',
    repoId: t.repo.id,
    enabled: true,
    source: { kind: 'none' },
    notify: 'always',
    schedule: { kind: 'weekly', day: 2, time: '09:30', hours: 6 },
  };
  expect(await t.ok('automations.proposals')).toEqual([{ id, sessionId: t.sessionId, input }]);
  expect(DESKTOP_ONLY_TOPICS.has('automations.proposals')).toBe(true);
  for (const [method, params] of [
    ['automations.proposals', {}],
    ['automations.respond', { id, input }],
  ] as const)
    expect(await t.call(method, params, device)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(await t.jobs()).toEqual([]);

  // The user moved it to Friday in the editor.
  const edited = { ...input, schedule: { ...input.schedule, day: 5 } };
  await t.ok('automations.respond', { id, input: edited });
  expect(await t.jobs()).toMatchObject([edited]);
  expect(await t.ok('automations.proposals')).toEqual([]);
  // A second click must not create it twice.
  expect(await t.call('automations.respond', { id, input })).toMatchObject({ error: { code: 'conflict' } });
  expect(await t.jobs()).toHaveLength(1);
});

it('refuses a draft that leaves out something only the user can decide', async () => {
  const t = await setup();
  for (const missing of ['schedule', 'mode', 'provider'])
    await expect(t.create({ ...draft, [missing]: undefined })).rejects.toThrow(`arguments: ${missing}`);
  for (const [field, schedule] of [
    ['weekday', { every: 'week', time: '09:30' }],
    ['time', { every: 'week', weekday: 'Tuesday' }],
    ['day', { every: 'month', time: '09:30' }],
    ['time', { every: 'day', time: '9.30' }],
    ['weekday', { every: 'day', time: '09:30', weekday: 'Tuesday' }],
  ])
    await expect(t.create({ ...draft, schedule })).rejects.toThrow(`arguments: schedule.${field}`);
  await expect(t.create({ ...draft, source: { kind: 'github', name: 'shop' } })).rejects.toThrow(
    'source.name must be owner/repo.',
  );
  expect(await t.ok('automations.proposals')).toEqual([]);
});

it('replaces the draft waiting in the same chat and leaves other chats alone', async () => {
  const t = await setup();
  const other = await t.chat();
  await t.create({ ...draft, name: 'Other' }, other.id);
  const old = await t.create(draft);
  const { request_id } = await t.create({
    ...draft,
    mode: 'default',
    schedule: { every: 'hours', hours: 4 },
  });
  const pending = (await t.ok('automations.proposals')) as { id: string; input: object }[];
  expect(pending).toHaveLength(2);
  const current = pending.find((p) => p.id === request_id);
  expect(current?.input).toMatchObject({ schedule: { kind: 'interval', hours: 4 } });
  // The default is followed, not copied.
  expect(current?.input).not.toHaveProperty('mode');
  expect(await t.call('automations.respond', { id: old.request_id })).toMatchObject({
    error: { code: 'conflict' },
  });
  await t.ok('automations.respond', { id: request_id });
  t.ctx.bus.emit('session.removed', { sessionId: other.id });
  expect(await t.ok('automations.proposals')).toEqual([]);
  expect(await t.jobs()).toEqual([]);
});

it('says what is missing, keeps the draft while it is, and never shows a credential', async () => {
  const t = await setup();
  const secret = 'secret-value';
  await t.ok('connectors.save', {
    connector: {
      name: 'posthog',
      transport: 'http',
      url: 'https://example.org/mcp',
      enabled: true,
      headers: { Authorization: secret },
    },
  });
  const posthog = { ...draft, source: { kind: 'mcp', name: 'posthog' } };
  expect((await t.create({ ...draft, source: { kind: 'mcp', name: 'linear' } })).needs).toEqual([
    'Connect linear first (add_connector).',
  ]);
  expect((await t.create({ ...draft, source: { kind: 'github', name: 'acme/shop' } })).needs).toHaveLength(1);
  expect(await t.ok('automations.proposals')).toMatchObject([
    { input: { source: { kind: 'github', project: 'acme/shop' }, notify: 'findings' } },
  ]);
  const { request_id: id, needs } = await t.create(posthog);
  expect(needs).toEqual(['Turn on Automations for posthog in Settings → Integrations.']);
  expect(await t.overview()).toMatchObject({
    connections: [{ name: 'posthog', status: 'access_off' }],
    issue_access: { github: false, sentry: false },
  });
  const [proposal] = (await t.ok('automations.proposals')) as { input: object }[];
  expect((await t.call('automations.respond', { id, input: proposal?.input })).ok).toBe(false);
  expect(await t.ok('automations.proposals')).toHaveLength(1);

  const [{ revision }] = (await t.ok('connectors.list')) as [{ revision: string }];
  await t.ok('connectors.setEnabled', { name: 'posthog', revision, enabled: true, automation: true });
  await t.ok('automations.respond', { id, input: proposal?.input });
  const overview = await t.overview();
  expect(overview).toMatchObject({
    connections: [{ name: 'posthog', status: 'ready' }],
    automations: [{ name: draft.name, schedule: 'Tuesday at 09:30', enabled: true }],
  });
  expect(JSON.stringify([overview, t.events])).not.toContain(secret);
});
