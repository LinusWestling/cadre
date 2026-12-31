import { mkdir, realpath, rename, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { METHODS, type SessionSummary, TASK_LIMITS } from '@aieditor/shared';
import { describe, expect, it, onTestFinished } from 'vitest';
import { readJson, writeJson } from '../src/core/jsonFile.ts';
import { repoIdFor } from '../src/modules/repos/index.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { device, testContext } from './support/context.ts';
import { fakeBackend } from './support/fakeBackend.ts';
import { newRepo } from './support/git.ts';
import { active, taskRig } from './support/tasks.ts';

const criterion = { text: 'Open offline', met: true, evidence: 'Tested in airplane mode' };
const fields = { title: 'Offline trails', criteria: [criterion], completed: false };
const conflict = { ok: false, error: { code: 'conflict' } };

async function rig() {
  const r = await taskRig();
  onTestFinished(r.stop);
  const { id } = await r.reg.create(r.req);
  return { ...r, id };
}

describe('the user’s tasks', () => {
  it('accepts bounded, explicit user input', () => {
    const { params, access } = METHODS['session.saveTask'];
    expect(access).toBe('device');
    const valid = { repoId: 'r', ...fields };
    expect(params.parse(valid)).toEqual(valid);
    expect(params.safeParse({ ...valid, criteria: [] }).success).toBe(true);
    for (const patch of [
      { title: '   ' },
      { title: 't'.repeat(TASK_LIMITS.title + 1) },
      { criteria: [{ ...criterion, text: '\n' }] },
      { sessionIds: ['other'] },
      { revision: -1 },
      { completed: undefined },
    ])
      expect(params.safeParse({ ...valid, ...patch }).success).toBe(false);
  });

  it('adds and edits several tasks, whatever happens to the chats', async () => {
    const { reg, call, events, id } = await rig();
    events.length = 0;
    const a = await reg.saveTask({ repoId: 'r', ...fields });
    const b = await reg.saveTask({ repoId: 'r', ...fields, title: 'Maps', criteria: [] });
    expect(active(reg)).toEqual([a, b]);
    expect(events.filter((e) => e.topic === 'session.tasksChanged')).toHaveLength(2);
    await reg.archive(id, true);
    const edit = { repoId: 'r', taskId: a.id, revision: a.revision, ...fields, title: 'Trails' };
    const [saved, stale] = await Promise.all([
      call('session.saveTask', edit, device),
      call('session.saveTask', { ...edit, title: 'Too late' }, device),
    ]);
    expect(saved).toMatchObject({ ok: true, result: { id: a.id, title: 'Trails', criteria: [criterion] } });
    expect(stale).toMatchObject(conflict);
    expect(active(reg).map((t) => t.title)).toEqual(['Trails', 'Maps']);
    expect(reg.get(id)).not.toHaveProperty('task');
  });

  it('refuses unknown repositories and tasks', async () => {
    const { reg, call } = await rig();
    expect(await call('session.saveTask', { repoId: 'nowhere', ...fields })).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
    expect(
      await call('session.saveTask', { repoId: 'r', taskId: 'gone', revision: 1, ...fields }),
    ).toMatchObject(conflict);
    expect(reg.listTasks().active).toEqual([]);
  });

  it('does not let a list grow past its limit', async () => {
    const { reg } = await rig();
    const items = (n: number) => Array.from({ length: n }, (_, i) => ({ ...criterion, text: `Item ${i}` }));
    await reg.saveTask({ repoId: 'r', ...fields, criteria: items(TASK_LIMITS.criteria) });
    await expect(
      reg.saveTask({ repoId: 'r', ...fields, criteria: items(TASK_LIMITS.criteria + 1) }),
    ).rejects.toThrow();
  });

  it('announces only what was written, and can be tried again at the same revision', async () => {
    const { reg, call, dataDir, events } = await rig();
    const task = await reg.saveTask({ repoId: 'r', ...fields });
    const file = path.join(dataDir, 'repo-tasks.json');
    // A directory in the way reliably makes the atomic rename fail, even with elevated permissions.
    await rename(file, `${file}.backup`);
    await mkdir(file);
    events.length = 0;
    const edit = { repoId: 'r', taskId: task.id, revision: task.revision, ...fields, title: 'Kept' };
    expect(await call('session.saveTask', edit)).toMatchObject({ ok: false });
    await expect(reg.archiveTask('r', task.revision, task.id)).rejects.toThrow(/save/);
    expect(active(reg)).toEqual([task]);
    expect(events).toEqual([]);
    await rmdir(file);
    await rename(`${file}.backup`, file);
    expect(await call('session.saveTask', edit)).toMatchObject({ ok: true, result: { title: 'Kept' } });
    expect(await readJson(file, null)).toMatchObject({
      format: 3,
      repos: { r: { tasks: { [task.id ?? '']: { title: 'Kept' } } } },
    });
  });

  it('keeps linked checkouts of sibling bare repositories separate on create and resume', async () => {
    const { ctx, bus, dataDir, settings, router, call } = await testContext();
    const reg = new LiveSessionRegistry({
      dataDir,
      bus,
      settings,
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
    const task = await reg.saveTask({ repoId: a.root, ...fields });
    const resumed = await call('session.resume', { repoId: b.repoId, backend, externalId: 'old' });
    if (!resumed.ok) throw new Error(resumed.error.message);
    const other = resumed.result as SessionSummary;
    expect(other.taskRepoId).toBe(b.root);
    expect(active(reg, b.root)).toEqual([]);
    await reg.saveTask({ repoId: b.root, ...fields, title: 'Separate' });
    await reg.archiveTask(a.root, task.revision, task.id);
    expect(active(reg, a.root)).toEqual([]);
    expect(active(reg, b.root)).toMatchObject([{ title: 'Separate' }]);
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
        log: ctx.log,
        repos: removed ? repos : undefined,
      });
      await reg.load();
      reg.registerBackend(fakeBackend().backend);
      expect(reg.get(old.id)?.taskRepoId).toBe(main.id);
      const [migrated] = active(reg, main.id);
      expect(migrated).toEqual({ ...task, id: expect.any(String) });
      expect(await readJson(path.join(dataDir, 'repo-tasks.json'), null)).toMatchObject({
        format: 3,
        repos: { [main.id]: { tasks: { [migrated?.id ?? '']: migrated } } },
      });
      await reg.stopAll();
    },
  );

  it('merges old tasks once, preserving links, titles and evidence, without reviving deleted data', async () => {
    const { ctx, bus, dataDir, settings, sessions } = await testContext();
    const deps = { dataDir, bus, settings, log: ctx.log };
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
      id: expect.any(String),
      ...fields,
      title: 'Maps',
      mergedTitles: [fields.title],
      criteria: [criterion, newer],
      revision: 8,
      sessionIds: [a.id, b.id],
    };
    expect(active(reg)).toEqual([merged]);
    expect(active(reg, 'other')).toEqual([]);
    expect(reg.get(a.id)).not.toHaveProperty('task');
    await reg.stopAll();
    expect(await readJson(sessionFile(a.id), null)).not.toHaveProperty('summary.task');
    const next = new LiveSessionRegistry(deps);
    await next.load();
    expect(active(next)).toEqual([merged]);
    await next.archiveTask('r', 8);
    await next.stopAll();
    // Simulate an old chat file surviving a crash during migration.
    await writeJson(sessionFile(a.id), { summary: old, items: [] });
    const final = new LiveSessionRegistry(deps);
    await final.load();
    expect(active(final)).toEqual([]);
    expect(final.listTasks().versions).toEqual({ r: 9 });
    await final.stopAll();
  });
});
