import path from 'node:path';
import { expect, it } from 'vitest';
import { readJson, writeJson } from '../src/core/jsonFile.ts';
import { registerHub } from '../src/modules/hub/index.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { createWorktreeService } from '../src/modules/worktrees/index.ts';
import { device, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { fakeBackend } from './support/fakeBackend.ts';

const fields = {
  title: 'Search',
  criteria: [{ text: 'Filter', met: true, evidence: 'Verified in the app' }],
  completed: false,
};
const repoId = 'r';
const ref = (revision: number) => ({ repoId, revision });
const conflict = { ok: false, error: { code: 'conflict' } };

it('archives only on request, projects the next task and restores a selected version across restarts', async () => {
  const { ctx, bus, dataDir, settings, router, call, events } = await testContext();
  const deps = { dataDir, bus, settings, plan: { level: () => 'admin' as const }, log: ctx.log };
  const reg = new LiveSessionRegistry(deps);
  await reg.load();
  reg.registerBackend(fakeBackend().backend);
  ctx.sessions = reg;
  registerSessions(router, ctx, { newWorktree: async () => dataDir });
  const req = { repoId, cwd: dataDir, provider: 'codex', backend: 'codex-acp' } as const;
  const { id } = await reg.create(req);
  const linked = await reg.create({ ...req, repoId: 'linked', taskRepoId: repoId });
  const child = await reg.create({ ...req, parentId: id, origin: 'hub' });
  const other = await reg.create({ ...req, repoId: 'other' });
  const snapshots = () => events.filter((e) => e.topic === 'session.tasksChanged').map((e) => e.data);
  const check = async (active: unknown[], archived: unknown[]) => {
    const result = { active, archived, boards: expect.any(Array) };
    expect(await call('session.listTasks', {}, device)).toEqual({ ok: true, result });
    expect(snapshots().at(-1)).toEqual(result);
  };

  await reg.updateRepoTask(id, 0, fields);
  await reg.updateRepoTask(other.id, 0, fields);
  const first = { repoId, task: { ...fields, id: reg.getRepoTask(id)?.id, sessionIds: [id], revision: 1 } };
  const separate = {
    repoId: 'other',
    task: { ...fields, id: reg.getRepoTask(other.id)?.id, sessionIds: [other.id], revision: 1 },
  };
  await reg.archive(id, true);
  await check([first, separate], []);
  expect(snapshots()).toHaveLength(2);
  const [archived, stale] = await Promise.all([
    call('session.archiveTask', ref(1), device),
    call('session.archiveTask', ref(1), device),
  ]);
  expect(archived).toEqual({ ok: true, result: null });
  expect(stale).toMatchObject(conflict);
  await check([separate], [first]);
  for (const chat of [id, linked.id, child.id]) {
    expect(reg.get(chat)?.task).toBeUndefined();
    expect(reg.get(chat)?.taskRevision).toBe(2);
    expect(reg.getRepoTask(chat)).toBeUndefined();
  }
  await expect(reg.updateRepoTask(child.id, 1, fields)).rejects.toThrow(/changed/);
  const next = { ...fields, title: 'Map', completed: true };
  await reg.setTask({ ...next, revision: 2, sessionId: linked.id });
  const second = {
    repoId,
    task: { ...next, id: reg.getRepoTask(linked.id)?.id, sessionIds: [linked.id], revision: 3 },
  };
  expect(reg.get(id)?.task).toEqual(second.task);
  expect(reg.get(child.id)?.task).toBeUndefined();
  expect(reg.getRepoTask(child.id)).toEqual(second.task);
  expect(await call('session.archiveTask', ref(1))).toMatchObject(conflict);
  expect(await call('session.restoreTask', ref(1), device)).toMatchObject(conflict);
  await check([second, separate], [first]);
  expect(snapshots()).toHaveLength(4);
  await reg.archiveTask(repoId, 3);
  await check([separate], [second, first]);
  await reg.stopAll();

  const restarted = new LiveSessionRegistry(deps);
  await restarted.load();
  expect(restarted.listTasks()).toMatchObject({ active: [separate], archived: [second, first] });
  expect(restarted.get(id)?.taskRevision).toBe(4);
  await restarted.restoreTask(repoId, 1);
  expect(restarted.get(linked.id)?.task).toEqual({ ...first.task, revision: 5 });
  expect(restarted.get(child.id)?.task).toBeUndefined();
  await expect(restarted.updateRepoTask(id, 1, null)).rejects.toThrow(/changed/);
  await restarted.updateRepoTask(id, 5, null);
  await restarted.stopAll();

  const final = new LiveSessionRegistry(deps);
  await final.load();
  expect(final.listTasks()).toMatchObject({
    active: [separate],
    archived: [{ ...first, task: { ...first.task, revision: 5 } }, second],
  });
  expect(final.get(id)?.taskRevision).toBe(6);
  await expect(final.restoreTask(repoId, 1)).rejects.toThrow(/archive/);
  await final.restoreTask(repoId, 3);
  expect(final.get(id)?.task).toEqual({ ...second.task, revision: 7 });
  await final.stopAll();
});

it('keeps both lists usable with no chats and only removes deleted chat links', async () => {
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
  const req = { repoId, cwd: dataDir, provider: 'codex', backend: 'codex-acp' } as const;
  const { id } = await reg.create(req);
  await reg.updateRepoTask(id, 0, fields);
  await reg.archiveTask(repoId, 1);
  await reg.updateRepoTask(id, 2, fields);
  expect(await call('session.close', { sessionId: id }, device)).toMatchObject({ ok: true });
  expect(reg.get(id)?.archived).toBe(true);
  expect(await call('session.delete', { sessionIds: [id] })).toMatchObject({ ok: false });
  expect(await call('session.delete', { sessionIds: [id], confirm: true }, device)).toMatchObject({
    ok: false,
    error: { code: 'forbidden' },
  });
  expect(reg.get(id)?.archived).toBe(true);
  expect(await call('session.delete', { sessionIds: [id], confirm: true })).toMatchObject({
    ok: true,
    result: { deleted: 1 },
  });
  expect(reg.list()).toEqual([]);
  const entry = (revision: number) => ({
    repoId,
    task: { ...fields, id: expect.any(String), sessionIds: [], revision },
  });
  expect(reg.listTasks()).toMatchObject({ active: [entry(4)], archived: [entry(1)] });
  events.length = 0;
  expect(await call('session.archiveTask', ref(4), device)).toEqual({ ok: true, result: null });
  const [restored, stale] = await Promise.all([
    call('session.restoreTask', ref(1), device),
    call('session.restoreTask', ref(4), device),
  ]);
  expect(restored).toEqual({ ok: true, result: null });
  expect(stale).toMatchObject(conflict);
  expect(events).toMatchObject([
    { topic: 'session.tasksChanged', data: { active: [], archived: [entry(4), entry(1)] } },
    { topic: 'session.tasksChanged', data: { active: [entry(6)], archived: [entry(4)] } },
  ]);
  expect((await reg.create(req)).task).toEqual(entry(6).task);
  await reg.stopAll();
});

it('expires a pending offer on archive and prevents acceptance after restore', async () => {
  const { ctx, bus, dataDir, settings, router, events } = await testContext();
  const reg = new LiveSessionRegistry({
    dataDir,
    bus,
    settings,
    plan: { level: () => 'admin' as const },
    log: ctx.log,
    env: () => ({}),
  });
  await reg.load();
  const fake = fakeBackend();
  reg.registerBackend(fake.backend);
  ctx.sessions = reg;
  const hub = registerHub(router, ctx, { worktrees: createWorktreeService(ctx) });
  hub.setPort(4920);
  try {
    const { id } = await reg.create({ repoId, cwd: dataDir, provider: 'codex' });
    await reg.updateRepoTask(id, 0, fields);
    await reg.prompt(id, 'Could we also sort?', 'device');
    await eventually(() => fake.lives[0]?.prompts.length);
    events.length = 0;
    expect(await reg.setTaskOffer(id, { title: fields.title, criteria: ['Sort'], revision: 1 })).toBe(true);
    const offerId = reg.get(id)?.taskOffer?.id;
    expect(events.some((e) => e.topic === 'session.tasksChanged')).toBe(false);
    await reg.archiveTask(repoId, 1);
    expect(reg.get(id)?.taskOffer).toBeUndefined();
    await reg.restoreTask(repoId, 1);
    await expect(reg.setTask({ sessionId: id, revision: 3, offerId, ...fields })).rejects.toThrow(
      /no longer/,
    );
  } finally {
    hub.service.dispose();
    await reg.stopAll();
  }
});

it('rejects duplicate or future archive revisions without overwriting the damaged file', async () => {
  const { ctx, bus, dataDir, settings } = await testContext();
  const file = path.join(dataDir, 'repo-tasks.json');
  const task = { ...fields, sessionIds: [], revision: 1 };
  for (const archived of [[task, task], [{ ...task, revision: 2 }]]) {
    const data = { r: { current: { revision: 2 }, archived } };
    await writeJson(file, data);
    const reg = new LiveSessionRegistry({
      dataDir,
      bus,
      settings,
      plan: { level: () => 'admin' as const },
      log: ctx.log,
    });
    await reg.load();
    expect(() => reg.listTasks()).toThrow(/repo-tasks.json/);
    await expect(reg.restoreTask(repoId, 1)).rejects.toThrow(/repo-tasks.json/);
    await reg.stopAll();
    expect(await readJson(file, null)).toEqual(data);
  }
});

it('deletes only confirmed archive versions across repositories and rejects stale batches atomically', async () => {
  const { ctx, bus, dataDir, settings, router, call, events } = await testContext();
  const deps = { dataDir, bus, settings, plan: { level: () => 'admin' as const }, log: ctx.log };
  const reg = new LiveSessionRegistry(deps);
  await reg.load();
  reg.registerBackend(fakeBackend().backend);
  ctx.sessions = reg;
  registerSessions(router, ctx, { newWorktree: async () => dataDir });
  const req = { cwd: dataDir, provider: 'codex', backend: 'codex-acp' } as const;
  const a = await reg.create({ ...req, repoId });
  const b = await reg.create({ ...req, repoId: 'other' });
  for (const chat of [a, b]) {
    await reg.updateRepoTask(chat.id, 0, fields);
    await reg.archiveTask(chat.repoId, 1);
    await reg.updateRepoTask(chat.id, 2, fields);
    await reg.archiveTask(chat.repoId, 3);
  }
  await reg.restoreTask(repoId, 3);
  const remove = (tasks: ReturnType<typeof ref>[]) =>
    call('session.deleteArchivedTasks', { tasks, confirm: true }, device);
  const before = reg.listTasks();
  const other = { repoId: 'other', revision: 1 };
  events.length = 0;
  await expect(remove([other, ref(3)])).resolves.toMatchObject(conflict);
  await expect(remove([ref(5)])).resolves.toMatchObject(conflict);
  expect(reg.listTasks()).toEqual(before);
  expect(events).toEqual([]);
  await expect(remove([ref(1), other])).resolves.toEqual({ ok: true, result: null });
  const remaining = {
    boards: expect.any(Array),
    active: before.active,
    archived: before.archived.filter((t) => t.task.revision === 3),
  };
  expect(reg.listTasks()).toEqual(remaining);
  expect(events.filter((e) => e.topic === 'session.tasksChanged')).toEqual([
    { topic: 'session.tasksChanged', data: remaining },
  ]);
  await reg.stopAll();
  const restarted = new LiveSessionRegistry(deps);
  await restarted.load();
  expect(restarted.listTasks()).toEqual(remaining);
  expect(restarted.list()).toHaveLength(2);
  await expect(restarted.restoreTask(repoId, 1)).rejects.toThrow();
  await restarted.stopAll();
});
