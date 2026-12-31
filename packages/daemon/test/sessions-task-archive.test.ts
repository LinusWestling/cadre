import path from 'node:path';
import { beforeEach, expect, it, onTestFinished } from 'vitest';
import { readJson, writeJson } from '../src/core/jsonFile.ts';
import { device } from './support/context.ts';
import { active, taskRig } from './support/tasks.ts';

const fields = {
  title: 'Search',
  criteria: [{ text: 'Filter', met: true, evidence: 'Verified in the app' }],
  completed: false,
};
const repoId = 'r';
const conflict = { ok: false, error: { code: 'conflict' } };

let r: Awaited<ReturnType<typeof taskRig>>;
beforeEach(async () => {
  r = await taskRig();
  const { stop } = r;
  onTestFinished(stop);
  await r.reg.create(r.req);
});
const add = (title: string, repo = repoId) => r.reg.saveTask({ repoId: repo, ...fields, title });

it('archives and restores one of several tasks, across restarts', async () => {
  const a = await add('A');
  const b = await add('B');
  const ref = { repoId, taskId: a.id, revision: a.revision };
  r.events.length = 0;
  const [archived, again] = await Promise.all([
    r.call('session.archiveTask', ref, device),
    r.call('session.archiveTask', ref, device),
  ]);
  expect(archived).toEqual({ ok: true, result: null });
  expect(again).toMatchObject(conflict);
  expect(r.events.map((e) => e.topic)).toEqual(['session.tasksChanged']);
  expect(r.reg.listTasks()).toMatchObject({ active: [{ task: b }], archived: [{ repoId, task: a }] });
  await r.reg.stopAll();

  const { reg } = await r.restart();
  expect(reg.listTasks().archived).toEqual([{ repoId, task: a }]);
  await reg.restoreTask(repoId, a.revision, a.id);
  expect(active(reg)).toEqual([b, { ...a, revision: expect.any(Number) }]);
  await expect(reg.restoreTask(repoId, a.revision, a.id)).rejects.toThrow(/archive/);
  await reg.stopAll();
});

it('keeps the list when its last chat is deleted', async () => {
  const task = await add('Search');
  const { id } = r.reg.list()[0]!;
  await r.reg.archive(id, true);
  expect(await r.call('session.delete', { sessionIds: [id], confirm: true })).toMatchObject({ ok: true });
  expect(r.reg.list()).toEqual([]);
  expect(active(r.reg)).toEqual([task]);
  expect(await r.reg.saveTask({ repoId, ...fields, title: 'Next' })).toMatchObject({ title: 'Next' });
});

it('rejects duplicate or future archive revisions without overwriting the damaged file', async () => {
  const file = path.join(r.dataDir, 'repo-tasks.json');
  const task = { ...fields, sessionIds: [], revision: 1 };
  for (const archived of [[task, task], [{ ...task, revision: 2 }]]) {
    const data = { r: { current: { revision: 2 }, archived } };
    await writeJson(file, data);
    const { reg } = await r.restart();
    expect(() => reg.listTasks()).toThrow(/repo-tasks.json/);
    await expect(reg.restoreTask(repoId, 1)).rejects.toThrow(/repo-tasks.json/);
    await reg.stopAll();
    expect(await readJson(file, null)).toEqual(data);
  }
});

it('deletes only confirmed archive versions across repositories and rejects stale batches atomically', async () => {
  await r.reg.create({ ...r.req, repoId: 'other' });
  const [a, b, c] = [await add('A'), await add('B'), await add('C', 'other')];
  const ref = (repo: string, t: typeof a) => ({ repoId: repo, taskId: t.id, revision: t.revision });
  await r.reg.archiveTask(repoId, a.revision, a.id);
  await r.reg.archiveTask('other', c.revision, c.id);
  const remove = (tasks: ReturnType<typeof ref>[]) =>
    r.call('session.deleteArchivedTasks', { tasks, confirm: true }, device);
  const before = r.reg.listTasks();
  r.events.length = 0;
  await expect(remove([ref('other', c), ref(repoId, b)])).resolves.toMatchObject(conflict);
  expect(r.reg.listTasks()).toEqual(before);
  expect(r.events).toEqual([]);
  await expect(remove([ref(repoId, a), ref('other', c)])).resolves.toEqual({ ok: true, result: null });
  expect(r.reg.listTasks()).toMatchObject({ active: [{ repoId, task: b }], archived: [] });
  expect(r.events.map((e) => e.topic)).toEqual(['session.tasksChanged']);
  await r.reg.stopAll();
  const { reg } = await r.restart();
  expect(reg.listTasks()).toMatchObject({ active: [{ repoId, task: b }], archived: [] });
  await reg.stopAll();
});
