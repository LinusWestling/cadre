import type { EventTopic, PermissionRequest, SessionSummary } from '@aieditor/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import { HubService, type HubWorktrees } from '../src/modules/hub/service.ts';
import { FakeSessionRegistry } from './support/fakeSessions.ts';

interface Rig {
  service: HubService;
  sessions: FakeSessionRegistry;
  bus: EventBus;
  events: Array<{ topic: EventTopic; data: unknown }>;
  session: (parentId?: string, autoDelegate?: boolean) => Promise<SessionSummary>;
}

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function rig(
  branchOf?: HubWorktrees['branchOf'],
  usageWarnPct?: () => number,
  kimiAgentApproval = false,
): Promise<Rig> {
  const bus = new EventBus();
  const sessions = new FakeSessionRegistry(bus);
  const events: Rig['events'] = [];
  bus.onAny((topic, data) => events.push({ topic, data }));
  const service = new HubService({
    sessions,
    bus,
    log: createLogger('test', true),
    limits: () => ({ maxDepth: 2, maxRunningChildren: 4, maxRunningTotal: 20 }),
    kimiAgentApproval: () => kimiAgentApproval,
    ...(usageWarnPct ? { usageWarnPct } : {}),
    worktrees: {
      branchOf: branchOf ?? (async () => null),
      previewBranch: async () => 'wt/child',
      createForSession: async (fromCheckout) => ({
        path: fromCheckout,
        branch: 'wt/child',
        baseBranch: null,
      }),
      tag: async () => undefined,
      hasRepository: async () => true,
      mainPathOf: async () => '/repo',
    },
  });
  cleanups.push(() => service.dispose());
  const session = (parentId?: string, autoDelegate = false) =>
    sessions.create({
      repoId: 'repo',
      cwd: '/repo',
      provider: 'codex',
      title: 'Test session',
      ...(parentId ? { parentId, origin: 'hub' as const } : {}),
      autoDelegate,
    });
  return { service, sessions, bus, events, session };
}

async function until<T>(fn: () => T | undefined, ms = 1000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function permission(sessionId: string, id = 'perm-1'): PermissionRequest {
  return {
    id,
    sessionId,
    title: 'Run tests',
    kind: 'shell',
    detail: { command: 'npm test', cwd: '/repo' },
    options: [
      { id: 'allow', kind: 'allow_once', label: 'Allow once' },
      { id: 'deny', kind: 'reject_once', label: 'Deny' },
    ],
    source: 'acp',
    createdAt: new Date().toISOString(),
  };
}

describe('hub report waits', () => {
  it('only the parent wait consumes reports queued for the parent', async () => {
    const r = await rig();
    const parent = await r.session();
    const sibling = await r.session();
    const child = await r.session(parent.id);

    const siblingWait = r.service.callTool(sibling.id, 'wait', {
      session_id: child.id,
      timeout_s: 5,
    });
    const parentWait = r.service.callTool(parent.id, 'wait', {
      session_id: child.id,
      timeout_s: 5,
    });
    await r.service.callTool(child.id, 'report_to_parent', { text: 'finished report' });

    const [siblingResult, parentResult] = await Promise.all([siblingWait, parentWait]);
    expect(siblingResult).toMatchObject({ reports: [], finished: true });
    expect(parentResult).toMatchObject({ finished: true, timed_out: false });
    if (!('reports' in parentResult)) throw new Error('expected a session wait result');
    expect(parentResult.reports).toHaveLength(1);
    expect(parentResult.reports[0]).toContain('finished report');
  });

  it('an aborted parent wait leaves queued reports for the next wait', async () => {
    const r = await rig();
    const parent = await r.session();
    const child = await r.session(parent.id);
    r.sessions.setState(child.id, 'running');
    const abort = new AbortController();
    const waiting = r.service.callTool(
      parent.id,
      'wait',
      { session_id: child.id, timeout_s: 5 },
      abort.signal,
    );

    const reporting = r.service.callTool(child.id, 'report_to_parent', { text: 'keep this report' });
    abort.abort();
    await reporting;

    await expect(waiting).resolves.toMatchObject({ reports: [], timed_out: true });
    const next = await r.service.callTool(parent.id, 'wait', {
      session_id: child.id,
      timeout_s: 5,
    });
    if (!('reports' in next)) throw new Error('expected a session wait result');
    expect(next.reports).toHaveLength(1);
    expect(next.reports[0]).toContain('keep this report');
  });
});

describe('hub child permission delivery', () => {
  it('returns every child permission through a wait on a different child without prompting twice', async () => {
    const r = await rig();
    const parent = await r.session();
    const target = await r.session(parent.id);
    const other = await r.session(parent.id);
    r.sessions.setState(parent.id, 'running');
    r.sessions.setState(target.id, 'running');
    r.sessions.setState(other.id, 'waiting');
    const waiting = r.service.callTool(parent.id, 'wait', {
      session_id: target.id,
      timeout_s: 1,
    });

    r.sessions.addPermission(permission(other.id, 'perm-other'));
    const result = await waiting;

    expect(result).toMatchObject({
      session_id: target.id,
      timed_out: false,
      permissions: [{ request_id: 'perm-other', session_id: other.id }],
    });
    expect(r.sessions.delivered).toEqual([]);
  });

  it('waits without a session id for permissions of any child', async () => {
    const r = await rig();
    const parent = await r.session();
    const child = await r.session(parent.id);
    r.sessions.setState(parent.id, 'running');
    r.sessions.setState(child.id, 'waiting');
    r.sessions.addPermission(permission(child.id, 'perm-any'));

    const result = await r.service.callTool(parent.id, 'wait', { timeout_s: 1 });

    expect(result).toMatchObject({
      timed_out: false,
      permissions: [{ request_id: 'perm-any', session_id: child.id }],
    });
  });

  it('prompts an idle parent once with everything answer_permission needs', async () => {
    const r = await rig(undefined, undefined, true);
    const parent = await r.session();
    const child = await r.sessions.create({
      repoId: 'repo',
      cwd: '/repo',
      provider: 'kimi',
      title: 'Kimi child',
      parentId: parent.id,
      origin: 'hub',
    });
    const request = permission(child.id, 'perm-kimi');

    r.sessions.addPermission(request);
    const delivered = await until(() => r.sessions.delivered[0]);

    expect(delivered).toMatchObject({
      fromSessionId: child.id,
      toSessionId: parent.id,
      direction: 'report',
      deliver: true,
    });
    expect(delivered.text).toContain(`request_id: ${request.id}`);
    expect(delivered.text).toContain(`session: ${child.title} (${child.id})`);
    expect(delivered.text).toContain(`title: ${request.title}`);
    expect(delivered.text).toContain('detail: {"command":"npm test","cwd":"/repo"}');
    expect(delivered.text).toContain('allow (allow_once): Allow once');
    expect(delivered.text).toContain('deny (reject_once): Deny');
    expect(delivered.text).toContain('answer_permission');

    r.sessions.addPermission(request);
    await new Promise((resolve) => setImmediate(resolve));
    expect(r.sessions.delivered).toHaveLength(1);
  });

  it('tells a busy parent about a permission once its turn ends without a wait', async () => {
    const r = await rig(undefined, undefined, true);
    const parent = await r.session();
    const child = await r.session(parent.id);
    r.sessions.setState(parent.id, 'running');

    r.sessions.addPermission(permission(child.id, 'perm-busy'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(r.sessions.delivered).toHaveLength(0);

    r.sessions.setState(parent.id, 'idle');
    r.sessions.emitUpdated(parent.id);
    const delivered = await until(() => r.sessions.delivered[0]);
    expect(delivered).toMatchObject({ toSessionId: parent.id, direction: 'report' });
    expect(delivered.text).toContain('request_id: perm-busy');

    r.sessions.setState(parent.id, 'running');
    r.sessions.emitUpdated(parent.id);
    r.sessions.setState(parent.id, 'idle');
    r.sessions.emitUpdated(parent.id);
    await new Promise((resolve) => setImmediate(resolve));
    expect(r.sessions.delivered).toHaveLength(1);
  });

  it('keeps Kimi approvals with the setting off, questions and limit raises user-only', async () => {
    const r = await rig();
    const parent = await r.session();
    const kimi = await r.sessions.create({
      repoId: 'repo',
      cwd: '/repo',
      provider: 'kimi',
      parentId: parent.id,
      origin: 'hub',
    });
    const child = await r.session(parent.id);
    r.sessions.addPermission(permission(kimi.id, 'perm-kimi-off'));
    r.sessions.addPermission({
      ...permission(child.id, 'perm-question'),
      kind: 'question',
      questions: [{ question: 'Continue?', options: [{ label: 'Yes' }], multiSelect: false }],
    });
    r.sessions.addPermission({
      ...permission(child.id, 'perm-limit'),
      kind: 'question',
      source: 'hub',
      limitRaise: { limit: 'perParent', current: 4, reason: 'More workers', provider: 'codex' },
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(r.sessions.delivered).toEqual([]);
    await expect(r.service.callTool(parent.id, 'list_permissions', {})).resolves.toEqual({ permissions: [] });
  });
});

describe('hub spawn resolution events', () => {
  it('emits hub.spawnResolved when an auto-approved spawn loses its parent before start', async () => {
    let requestBranch!: () => void;
    let releaseBranch!: () => void;
    const branchRequested = new Promise<void>((resolve) => {
      requestBranch = resolve;
    });
    const branch = new Promise<null>((resolve) => {
      releaseBranch = () => resolve(null);
    });
    const r = await rig(() => {
      requestBranch();
      return branch;
    });
    const parent = await r.session(undefined, true);

    const spawning = r.service.callTool(parent.id, 'spawn_session', {
      provider: 'claude',
      title: 'Child',
      task: 'Task',
      worktree: 'parent',
    });
    await branchRequested;
    r.sessions.sessions.delete(parent.id);
    releaseBranch();

    await expect(spawning).resolves.toMatchObject({
      status: 'denied',
      reason: 'parent session is gone',
    });
    expect(r.events).toContainEqual({
      topic: 'hub.spawnResolved',
      data: {
        requestId: expect.any(String),
        approved: false,
        by: 'auto-delegate',
        note: 'parent session is gone',
      },
    });
  });

  it('emits hub.spawnResolved when approval finds that the parent is gone', async () => {
    const r = await rig();
    const parent = await r.session();
    const spawning = r.service.callTool(parent.id, 'spawn_session', {
      provider: 'claude',
      title: 'Child',
      task: 'Task',
      worktree: 'parent',
    });
    const request = await until(() => r.service.listRequests()[0]);
    r.sessions.sessions.delete(parent.id);

    await expect(r.service.respond(request.id, { approve: true }, 'desktop')).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(spawning).resolves.toMatchObject({ status: 'denied' });
    expect(r.events).toContainEqual({
      topic: 'hub.spawnResolved',
      data: {
        requestId: request.id,
        approved: false,
        by: 'desktop',
        note: 'parent session is gone',
      },
    });
  });
});

function updateUsage(bus: EventBus, usedPct: number) {
  bus.emit('usage.updated', {
    provider: 'codex',
    backend: 'codex-acp',
    source: 'cli-command',
    available: true,
    login: { status: 'signed-in', method: null },
    updatedAt: new Date().toISOString(),
    windows: [{ id: 'session', label: '5-hour', usedPct }],
  });
}

it('delivers one hub notice to the parent when usage crosses 90%', async () => {
  const r = await rig();
  const parent = await r.session();
  const child = await r.session(parent.id);
  const sibling = await r.session(parent.id);
  updateUsage(r.bus, 88);
  expect(r.sessions.delivered).toEqual([]);
  updateUsage(r.bus, 92);
  updateUsage(r.bus, 94);
  expect(r.sessions.delivered).toEqual([
    {
      fromSessionId: child.id,
      toSessionId: parent.id,
      direction: 'report',
      deliver: true,
      text: `Hub notice: Codex 5-hour usage is at 92%. Your children on Codex: ${child.title}, ${sibling.title}. Consider pausing or moving work to another provider.`,
    },
  ]);
});

it('returns a warning at the configured threshold through an active wait without prompting twice', async () => {
  const r = await rig(undefined, () => 80);
  const parent = await r.session();
  await r.session(parent.id);
  const child = await r.session(parent.id);
  r.sessions.setState(child.id, 'running');
  const wait = r.service.callTool(parent.id, 'wait', { session_id: child.id, timeout_s: 1 });
  updateUsage(r.bus, 79);
  updateUsage(r.bus, 80);

  const result = await wait;
  expect(result).toMatchObject({
    finished: false,
    reports: [expect.stringContaining('Codex 5-hour usage is at 80%')],
  });
  expect(r.sessions.delivered).toEqual([
    expect.objectContaining({ fromSessionId: child.id, toSessionId: parent.id, deliver: false }),
  ]);
});
