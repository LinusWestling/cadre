import { mkdir, readFile, realpath, rename, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { METHODS, type SessionSummary, TASK_LIMITS } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { readJson, writeJson } from '../src/core/jsonFile.ts';
import { registerHub } from '../src/modules/hub/index.ts';
import { repoIdFor } from '../src/modules/repos/index.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { createWorktreeService } from '../src/modules/worktrees/index.ts';
import { device, testContext } from './support/context.ts';
import { fakeBackend } from './support/fakeBackend.ts';
import { newRepo } from './support/git.ts';

const criterion = { text: 'Open offline', met: true, evidence: 'Tested in airplane mode' };
const fields = { title: 'Offline trails', criteria: [criterion], completed: false };

describe('Track as task', () => {
  it('accepts bounded, explicit user input and reserves chat links for handoff', () => {
    const { params, access } = METHODS['session.setTask'];
    expect(access).toBe('device');
    const valid = { sessionId: 'p', revision: 0, ...fields };
    expect(params.parse(valid)).toEqual(valid);
    for (const patch of [
      { title: '   ' },
      { title: 't'.repeat(TASK_LIMITS.title + 1) },
      { criteria: [] },
      { criteria: Array(TASK_LIMITS.criteria + 1).fill(criterion) },
      { criteria: [{ ...criterion, text: '\n' }] },
      { criteria: [{ ...criterion, evidence: 'x'.repeat(TASK_LIMITS.evidence + 1) }] },
      { sessionIds: ['other'] },
      { revision: -1 },
      { completed: undefined },
    ])
      expect(params.safeParse({ ...valid, ...patch }).success).toBe(false);
  });

  it('keeps the repository task through handoffs, restart, archive and closing the last chat', async () => {
    const { ctx, bus, dataDir, settings, router, call, events } = await testContext();
    const deps = {
      dataDir,
      bus,
      settings,
      plan: { level: () => 'admin' as const },
      log: ctx.log,
      env: () => ({}),
    };
    const reg = new LiveSessionRegistry(deps);
    await reg.load();
    reg.registerBackend(fakeBackend().backend);
    ctx.sessions = reg;
    registerSessions(router, ctx, { newWorktree: async () => dataDir });
    const hub = registerHub(router, ctx, { worktrees: createWorktreeService(ctx) });
    const req = { repoId: 'r', cwd: dataDir, provider: 'codex', backend: 'codex-acp' } as const;
    const original = await reg.create({ ...req, title: 'Investigation' });
    const child = await reg.create({ ...req, origin: 'hub', parentId: original.id });
    const initial = { sessionId: original.id, revision: 0, ...fields };
    await expect(call('session.setTask', { ...initial, sessionId: child.id })).resolves.toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    const saved = await call('session.setTask', { ...initial, title: ' Offline trails ' }, device);
    const task = { ...fields, id: reg.getRepoTask(original.id)?.id, revision: 1, sessionIds: [original.id] };
    expect(saved).toMatchObject({ ok: true, result: { title: 'Investigation', task } });
    expect(events).toContainEqual({ topic: 'session.updated', data: expect.objectContaining({ task }) });
    expect(reg.items(original.id)).toHaveLength(0);
    await expect(call('session.setTask', initial)).resolves.toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });

    // A real handoff through the router, including the privacy choice. Task text stays out of the prompt.
    const handoff = async (sessionId: string) => {
      const result = await call('hub.handoff', {
        sessionId,
        provider: req.provider,
        backend: req.backend,
        readChat: false,
      });
      if (!result.ok) throw new Error(result.error.message);
      return result.result as SessionSummary;
    };
    const next = await handoff(original.id);
    expect(next).toMatchObject({ origin: 'user', depth: 0, handoffFromId: original.id });
    expect(JSON.stringify(reg.items(next.id))).not.toContain(criterion.evidence);
    const latest = await handoff(next.id);
    expect(reg.get(original.id)?.task).toEqual({
      ...task,
      revision: 3,
      sessionIds: [original.id, next.id, latest.id],
    });
    expect(reg.list().filter((s) => s.task)).toHaveLength(3);
    expect(reg.get(next.id)?.task).toBe(reg.get(original.id)?.task);
    expect(reg.get(child.id)?.task).toBeUndefined();
    await reg.archive(original.id, true);
    const edited = {
      title: 'Review saved trails',
      criteria: [
        { ...criterion, evidence: 'Tested after restart' },
        { text: 'Check the map', met: false, evidence: '' },
      ],
      completed: true,
    };
    await expect(
      call('session.setTask', { ...edited, sessionId: latest.id, revision: 3 }, device),
    ).resolves.toMatchObject({ ok: true });
    hub.service.dispose();
    await reg.stopAll();
    const restored = new LiveSessionRegistry(deps);
    await restored.load();
    expect(restored.get(original.id)?.task).toEqual({
      ...edited,
      id: task.id,
      revision: 4,
      sessionIds: [original.id, next.id, latest.id],
    });
    await restored.close(original.id);
    expect(restored.get(next.id)?.task).toMatchObject({
      ...edited,
      sessionIds: [next.id, latest.id],
    });
    await restored.close(latest.id);
    const reopened = await restored.setTask({ ...edited, sessionId: next.id, revision: 6, completed: false });
    expect(reopened.task).toEqual({
      ...edited,
      id: task.id,
      completed: false,
      sessionIds: [next.id],
      revision: 7,
    });
    await restored.close(next.id);
    await restored.stopAll();
    const empty = new LiveSessionRegistry(deps);
    await empty.load();
    empty.registerBackend(fakeBackend().backend);
    expect(empty.list()).toEqual([]);
    expect((await empty.create(req)).task).toEqual({
      ...edited,
      id: task.id,
      completed: false,
      sessionIds: [],
      revision: 8,
    });
    await empty.stopAll();
  });

  it('shares task edits between parents, linked checkouts and delegated agents, independent of chat activity', async () => {
    const { ctx, bus, dataDir, settings, router, call, events } = await testContext();
    const deps = {
      dataDir,
      bus,
      settings,
      plan: { level: () => 'admin' as const },
      log: ctx.log,
      env: () => ({}),
    };
    const reg = new LiveSessionRegistry(deps);
    await reg.load();
    reg.registerBackend(fakeBackend().backend);
    ctx.sessions = reg;
    registerSessions(router, ctx, { newWorktree: async () => dataDir });
    const repo = await newRepo();
    const checkout = path.join(dataDir, 'linked');
    repo.git('worktree', 'add', '-q', '-b', 'linked', checkout);
    const linked = await ctx.repos.open(checkout);
    const mainLocation = await ctx.repos.inspect(repo.dir);
    expect(ctx.repos.recent().find((r) => r.id === linked.id)).toMatchObject({ mainRepoId: mainLocation.id });
    const main = await ctx.repos.open(repo.dir);
    const req = { repoId: main.id, cwd: main.path, provider: 'codex', backend: 'codex-acp' } as const;
    const first = await reg.create(req);
    const other = await reg.create({ ...req, cwd: linked.path, title: 'Unrelated' });
    const separate = await reg.create({ ...req, repoId: 'separate', cwd: dataDir });
    const child = await reg.create({ ...req, origin: 'hub', parentId: other.id });
    const before = reg.get(other.id);
    await reg.setTask({ sessionId: first.id, revision: 0, ...fields });
    expect(reg.get(other.id)).toMatchObject({
      title: 'Unrelated',
      updatedAt: before?.updatedAt,
      task: { ...fields, sessionIds: [first.id] },
    });
    expect(events).toContainEqual({ topic: 'session.updated', data: reg.get(other.id) });
    const direct = await reg.create({ ...req, cwd: linked.path, repoId: linked.id });
    expect(direct.taskRepoId).toBe(main.id);
    expect(direct.task).toBe(reg.getRepoTask(first.id));
    await expect(
      call('session.create', {
        repoId: linked.id,
        worktree: { path: main.path },
        provider: 'codex',
        backend: req.backend,
      }),
    ).resolves.toMatchObject({ ok: true, result: { taskRepoId: main.id, task: direct.task } });
    expect(reg.getRepoTask(child.id)).toBe(direct.task);
    expect(reg.get(child.id)).toMatchObject({ taskRevision: 1 });
    expect(reg.get(child.id)?.task).toBeUndefined();
    await reg.updateRepoTask(child.id, 1, { ...fields, completed: true });
    expect(reg.getRepoTask(direct.id)).toEqual({
      id: direct.task?.id,
      ...fields,
      completed: true,
      sessionIds: [first.id, other.id],
      revision: 2,
    });
    expect(reg.getRepoTask(separate.id)).toBeUndefined();
    expect(reg.get(separate.id)?.taskRevision).toBeUndefined();
    await expect(reg.updateRepoTask(first.id, 1, fields)).rejects.toThrow(/changed/);
    await expect(reg.updateRepoTask(child.id, 2, { ...fields, criteria: [] })).rejects.toThrow(/criteria/);
    const remove = { sessionId: direct.id, revision: 2 };
    await expect(call('session.deleteTask', remove, device)).resolves.toMatchObject({ ok: false });
    await expect(call('session.deleteTask', { ...remove, confirm: false })).resolves.toMatchObject({
      ok: false,
    });
    await expect(
      call('session.deleteTask', { ...remove, confirm: true, sessionId: child.id }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    await expect(call('session.deleteTask', { ...remove, confirm: true }, device)).resolves.toMatchObject({
      ok: true,
    });
    for (const id of [first.id, other.id, child.id, direct.id]) {
      expect(reg.getRepoTask(id)).toBeUndefined();
      expect(reg.get(id)?.task).toBeUndefined();
      expect(reg.get(id)?.taskRevision).toBe(3);
    }
    await reg.stopAll();
    const restored = new LiveSessionRegistry(deps);
    await restored.load();
    expect(restored.get(child.id)?.taskRevision).toBe(3);
    await expect(restored.updateRepoTask(child.id, 0, fields)).rejects.toThrow(/changed/);
    await restored.updateRepoTask(child.id, 3, fields);
    expect(restored.get(direct.id)?.task).toEqual({
      ...fields,
      id: expect.any(String),
      sessionIds: [other.id],
      revision: 4,
    });
    await expect(restored.updateRepoTask(direct.id, 2, null)).rejects.toThrow(/changed/);
    expect(restored.getRepoTask(first.id)?.revision).toBe(4);
    await restored.stopAll();
  });

  it('keeps linked checkouts of sibling bare repositories separate on create and resume', async () => {
    const { ctx, bus, dataDir, settings, router, call } = await testContext();
    const reg = new LiveSessionRegistry({
      dataDir,
      bus,
      settings,
      plan: { level: () => 'admin' as const },
      log: ctx.log,
    });
    await reg.load();
    reg.registerBackend(fakeBackend().backend);
    ctx.sessions = reg;
    registerSessions(router, ctx, { newWorktree: async () => dataDir });
    const seed = await newRepo();
    const project = async (name: string) => {
      const bare = path.join(dataDir, `${name}.git`);
      const checkout = path.join(dataDir, name);
      seed.git('clone', '-q', '--bare', seed.dir, bare);
      seed.git('-C', bare, 'worktree', 'add', '-q', checkout, 'main');
      return { repoId: (await ctx.repos.open(checkout)).id, root: repoIdFor(await realpath(bare)) };
    };
    const a = await project('a');
    const b = await project('b');
    const backend = 'codex-acp';
    const created = await call('session.create', {
      repoId: a.repoId,
      worktree: 'main',
      provider: 'codex',
      backend,
    });
    if (!created.ok) throw new Error(created.error.message);
    const chat = created.result as SessionSummary;
    expect(chat.taskRepoId).toBe(a.root);
    await reg.setTask({ sessionId: chat.id, revision: 0, ...fields });
    const resumed = await call('session.resume', { repoId: b.repoId, backend, externalId: 'old' });
    if (!resumed.ok) throw new Error(resumed.error.message);
    const other = resumed.result as SessionSummary;
    expect(other.taskRepoId).toBe(b.root);
    expect(other.task).toBeUndefined();
    await reg.setTask({ sessionId: other.id, revision: 0, ...fields, title: 'Separate' });
    await reg.updateRepoTask(chat.id, 1, null);
    expect(reg.getRepoTask(other.id)?.title).toBe('Separate');
    await reg.stopAll();
  });

  it.each([true, false])(
    'migrates a project with only a sibling chat (sibling removed: %s)',
    async (removed) => {
      const { ctx, repos, bus, dataDir, settings, sessions } = await testContext();
      const repo = await newRepo();
      const linked = path.join(dataDir, 'project');
      const sibling = path.join(dataDir, 'sibling');
      repo.git('worktree', 'add', '-q', '-b', 'linked', linked);
      repo.git('worktree', 'add', '-q', '-b', 'sibling', sibling);
      const project = await repos.open(linked);
      const main = await repos.open(repo.dir);
      const req = {
        repoId: project.id,
        cwd: await realpath(sibling),
        provider: 'codex',
        backend: 'codex-acp',
      } as const;
      const old = await sessions.create(req);
      const task = { ...fields, revision: 2, sessionIds: [old.id] };
      await writeJson(path.join(dataDir, 'sessions', `${old.id}.json`), {
        summary: { ...old, task },
        items: [],
      });
      if (removed) repo.git('worktree', 'remove', sibling);
      const reg = new LiveSessionRegistry({
        dataDir,
        bus,
        settings,
        plan: { level: () => 'admin' as const },
        log: ctx.log,
        repos: removed ? repos : undefined,
      });
      await reg.load();
      reg.registerBackend(fakeBackend().backend);
      expect(reg.get(old.id)?.taskRepoId).toBe(main.id);
      const migrated = (await reg.create({ ...req, cwd: project.path })).task;
      expect(migrated).toEqual({ ...task, id: expect.any(String) });
      expect(await readJson(path.join(dataDir, 'repo-tasks.json'), null)).toMatchObject({
        format: 2,
        boards: { [main.id]: { tasks: { [migrated?.id ?? '']: migrated } } },
      });
      await reg.stopAll();
    },
  );

  it('merges old tasks once, preserving links, titles and evidence, without reviving deleted data', async () => {
    const { ctx, bus, dataDir, settings, sessions } = await testContext();
    const deps = { dataDir, bus, settings, plan: { level: () => 'admin' as const }, log: ctx.log };
    const req = { repoId: 'r', cwd: dataDir, provider: 'codex', backend: 'codex-acp' } as const;
    const a = await sessions.create(req);
    const b = await sessions.create({ ...req, cwd: path.join(dataDir, 'worktree') });
    const separate = await sessions.create({ ...req, repoId: 'other' });
    const sessionFile = (id: string) => path.join(dataDir, 'sessions', `${id}.json`);
    const old = {
      ...a,
      archived: true,
      updatedAt: '2025-01-01',
      task: { ...fields, completed: true, revision: 7, sessionIds: [a.id, separate.id, 'missing'] },
    };
    const newer = { text: 'Search', met: false, evidence: 'Partial' };
    await writeJson(sessionFile(a.id), { summary: old, items: [] });
    await writeJson(sessionFile(b.id), {
      summary: {
        ...b,
        updatedAt: '2025-01-02',
        task: { ...fields, title: 'Maps', criteria: [criterion, newer], revision: 1, sessionIds: [b.id] },
      },
      items: [],
    });
    await writeJson(sessionFile(separate.id), { summary: separate, items: [] });
    const reg = new LiveSessionRegistry(deps);
    await reg.load();
    const merged = {
      id: reg.getRepoTask(a.id)?.id,
      ...fields,
      title: 'Maps',
      mergedTitles: [fields.title],
      criteria: [criterion, newer],
      revision: 8,
      sessionIds: [a.id, b.id],
    };
    expect(reg.getRepoTask(a.id)).toEqual(merged);
    expect(reg.getRepoTask(b.id)).toEqual(merged);
    expect(reg.getRepoTask(separate.id)).toBeUndefined();
    await reg.stopAll();
    expect(await readJson(sessionFile(a.id), null)).not.toHaveProperty('summary.task');
    const next = new LiveSessionRegistry(deps);
    await next.load();
    expect(next.getRepoTask(a.id)).toEqual(merged);
    await next.updateRepoTask(b.id, 8, null);
    await next.stopAll();
    // Simulate an old chat file surviving a crash during migration.
    await writeJson(sessionFile(a.id), { summary: old, items: [] });
    const final = new LiveSessionRegistry(deps);
    await final.load();
    expect(final.getRepoTask(a.id)).toBeUndefined();
    expect(final.get(a.id)?.taskRevision).toBe(9);
    await final.stopAll();
  });

  it('publishes only committed edits and links, and retries a failed deletion at the same revision', async () => {
    const { ctx, bus, dataDir, settings, router, call, events } = await testContext();
    const reg = new LiveSessionRegistry({
      dataDir,
      bus,
      settings,
      plan: { level: () => 'admin' as const },
      log: ctx.log,
    });
    await reg.load();
    reg.registerBackend(fakeBackend().backend);
    ctx.sessions = reg;
    registerSessions(router, ctx, { newWorktree: async () => dataDir });
    const req = { repoId: 'r', cwd: dataDir, provider: 'codex', backend: 'codex-acp' } as const;
    const { id } = await reg.create(req);
    await reg.waitFor(id, ['idle'], { timeoutMs: 2000 });
    const file = path.join(dataDir, 'repo-tasks.json');
    const edit = { sessionId: id, revision: 0, ...fields };
    const [saved, stale] = await Promise.all([
      call('session.setTask', edit),
      call('session.setTask', { ...edit, title: 'Too late' }),
    ]);
    expect(saved).toMatchObject({ ok: true });
    expect(stale).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const task = { ...fields, id: reg.getRepoTask(id)?.id, revision: 1, sessionIds: [id] };
    expect(await readJson(file, null)).toMatchObject({
      format: 2,
      boards: { r: { tasks: { [task.id ?? '']: task } } },
    });
    // A directory in the way reliably makes the atomic rename fail, even with elevated permissions.
    await rename(file, `${file}.backup`);
    await mkdir(file);
    const remove = { sessionId: id, revision: 1, confirm: true };
    events.length = 0;
    await expect(call('session.deleteTask', remove)).resolves.toMatchObject({
      ok: false,
      error: { code: 'internal' },
    });
    await expect(reg.archiveTask(req.repoId, 1)).rejects.toThrow(/save/);
    expect(reg.listTasks()).toMatchObject({ active: [{ repoId: req.repoId, task }], archived: [] });
    await expect(reg.updateRepoTask(id, 1, { ...fields, title: 'Lost' })).rejects.toThrow();
    await expect(reg.create({ ...req, handoffFromId: id })).rejects.toThrow();
    await expect(reg.close(id)).rejects.toThrow();
    expect(reg.get(id)?.task).toEqual(task);
    expect(reg.list()).toHaveLength(1);
    expect(events).toEqual([]);
    await rmdir(file);
    await rename(`${file}.backup`, file);
    await expect(call('session.deleteTask', remove)).resolves.toMatchObject({ ok: true });
    expect(await readJson(file, null)).toMatchObject({
      boards: { r: { version: 2, tasks: {}, archived: [task] } },
    });
    await reg.stopAll();
  });

  it('serializes competing handoffs and closes against the latest committed task', async () => {
    const { ctx, bus, dataDir, settings } = await testContext();
    const reg = new LiveSessionRegistry({
      dataDir,
      bus,
      settings,
      plan: { level: () => 'admin' as const },
      log: ctx.log,
    });
    await reg.load();
    reg.registerBackend(fakeBackend().backend);
    const req = { repoId: 'r', cwd: dataDir, provider: 'codex', backend: 'codex-acp' } as const;
    const { id } = await reg.create(req);
    const [, a, b] = await Promise.all([
      reg.updateRepoTask(id, 0, fields),
      reg.create({ ...req, handoffFromId: id }),
      reg.create({ ...req, handoffFromId: id }),
    ]);
    const file = path.join(dataDir, 'repo-tasks.json');
    const key = reg.getRepoTask(id)?.id ?? '';
    expect(await readJson(file, null)).toMatchObject({
      boards: { r: { tasks: { [key]: { ...fields, revision: 3, sessionIds: [id, a.id, b.id] } } } },
    });
    await Promise.all([reg.close(a.id), reg.close(b.id)]);
    expect(await readJson(file, null)).toMatchObject({
      boards: { r: { tasks: { [key]: { ...fields, revision: 5, sessionIds: [id] } } } },
    });
    expect(reg.getRepoTask(id)?.revision).toBe(5);
    await reg.stopAll();
  });

  it.each(['{"r":', '{"r":{"revision":3,"title":"Incomplete"}}', '[]'])(
    'keeps chats usable and suppresses legacy tasks until a damaged file is restored (%s)',
    async (damaged) => {
      const { ctx, bus, dataDir, settings, sessions } = await testContext();
      const deps = { dataDir, bus, settings, plan: { level: () => 'admin' as const }, log: ctx.log };
      const req = { repoId: 'r', cwd: dataDir, provider: 'codex', backend: 'codex-acp' } as const;
      const old = await sessions.create(req);
      const task = { ...fields, revision: 2, sessionIds: [old.id] };
      const chat = path.join(dataDir, 'sessions', `${old.id}.json`);
      await writeJson(chat, { summary: { ...old, task }, items: [] });
      const file = path.join(dataDir, 'repo-tasks.json');
      await writeFile(file, damaged);
      const reg = new LiveSessionRegistry(deps);
      await reg.load();
      reg.registerBackend(fakeBackend().backend);
      expect(reg.get(old.id)?.id).toBe(old.id);
      expect(reg.get(old.id)?.task).toBeUndefined();
      expect(() => reg.getRepoTask(old.id)).toThrow(/repo-tasks.json/);
      await expect(reg.updateRepoTask(old.id, 0, fields)).rejects.toThrow(/repo-tasks.json/);
      const next = await reg.create({ ...req, handoffFromId: old.id });
      await reg.close(next.id);
      await reg.archive(old.id, true);
      await reg.stopAll();
      expect(await readFile(file, 'utf8')).toBe(damaged);
      expect(await readJson(chat, null)).toMatchObject({ summary: { task, archived: true } });
      await writeJson(file, { r: { revision: 3 } });
      const recovered = new LiveSessionRegistry(deps);
      await recovered.load();
      expect(recovered.get(old.id)?.task).toBeUndefined();
      expect(recovered.get(old.id)?.taskRevision).toBe(3);
      await recovered.updateRepoTask(old.id, 3, fields);
      await recovered.stopAll();
    },
  );

  it('lets devices and agents update oversized imports without letting them grow', async () => {
    const { ctx, bus, dataDir, settings, sessions, router, call } = await testContext();
    const req = { repoId: 'r', cwd: dataDir, provider: 'codex', backend: 'codex-acp' } as const;
    const a = await sessions.create(req);
    const b = await sessions.create(req);
    const pending = { text: 'Still pending', met: false, evidence: '' };
    const existing = Array.from({ length: TASK_LIMITS.criteria }, (_, i) => ({
      ...criterion,
      text: String(i),
    }));
    for (const summary of [a, b]) {
      const task = {
        ...fields,
        completed: true,
        criteria: summary === a ? existing : [pending],
        revision: 1,
        sessionIds: [summary.id],
      };
      await writeJson(path.join(dataDir, 'sessions', `${summary.id}.json`), {
        summary: { ...summary, task },
        items: [],
      });
    }
    const reg = new LiveSessionRegistry({
      dataDir,
      bus,
      settings,
      plan: { level: () => 'admin' as const },
      log: ctx.log,
    });
    await reg.load();
    ctx.sessions = reg;
    registerSessions(router, ctx, { newWorktree: async () => dataDir });
    expect(reg.getRepoTask(a.id)?.completed).toBe(false);
    expect(reg.getRepoTask(a.id)?.criteria).toHaveLength(TASK_LIMITS.criteria + 1);
    const progress = { ...fields, criteria: [...existing, { ...pending, met: true, evidence: 'Checked' }] };
    await expect(
      call('session.setTask', { ...progress, sessionId: a.id, revision: 2 }, device),
    ).resolves.toMatchObject({ ok: true });
    await reg.updateRepoTask(b.id, 3, { ...progress, completed: true });
    expect(reg.getRepoTask(a.id)?.completed).toBe(true);
    await expect(
      reg.updateRepoTask(a.id, 4, { ...fields, criteria: [...progress.criteria, criterion] }),
    ).rejects.toThrow(/criteria/);
    await reg.updateRepoTask(a.id, 4, fields);
    await expect(reg.updateRepoTask(b.id, 5, progress)).rejects.toThrow(/criteria/);
    await reg.stopAll();
  });
});
