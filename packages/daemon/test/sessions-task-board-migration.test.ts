import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readJson, writeJson } from '../src/core/jsonFile.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { testContext } from './support/context.ts';

const met = { text: 'Open offline', met: true, evidence: 'Tested in airplane mode' };
const open = { text: 'Check the map', met: false, evidence: '' };

/** The file as the repository board saved it, and the chats it links. */
async function setup() {
  const { ctx, bus, dataDir, settings, sessions } = await testContext();
  const req = { repoId: 'r', cwd: dataDir, provider: 'codex', backend: 'codex-acp' } as const;
  const a = await sessions.create(req);
  const b = await sessions.create(req);
  for (const summary of [a, b])
    await writeJson(join(dataDir, 'sessions', `${summary.id}.json`), { summary, items: [] });
  const task = (id: string, revision: number, over: object = {}) => ({
    id,
    title: 'Task ' + id,
    criteria: [met, open],
    completed: false,
    sessionIds: [] as string[],
    revision,
    ...over,
  });
  const tasks = {
    linked: task('linked', 11, {
      sessionIds: [a.id],
      sourceUrl: 'https://github.com/acme/app/issues/8',
      mergedTitles: ['Old name'],
    }),
    bare: task('bare', 3, { criteria: [], description: 'Written on the board' }),
    done: task('done', 6, { criteria: [met], completed: true }),
  };
  const archived = [
    task('newer', 9, { sessionIds: [b.id], description: 'Parked' }),
    task('older', 4, { criteria: [met], completed: true }),
  ];
  const column = (id: string, role: string, taskIds: string[] = []) => ({ id, name: id, role, taskIds });
  const data = {
    format: 2,
    boards: {
      r: {
        repoId: 'r',
        version: 14,
        revision: 8,
        tasks,
        archived,
        columns: [
          column('backlog', 'backlog', ['bare']),
          column('progress', 'progress', ['linked']),
          column('qa', 'custom'),
          column('done', 'done', ['done']),
        ],
        bindings: { [a.id]: 'linked' },
        receipts: { 'todo:t1': 'bare', 'op:create': 'done' },
        positions: {
          newer: { columnId: 'qa', index: 0, parents: [b.id] },
          older: { columnId: 'done', index: 0, parents: [] },
        },
      },
      '~personal': {
        repoId: '~personal',
        version: 2,
        revision: 1,
        tasks: { mine: task('mine', 2, { sourceTodoId: 't2' }) },
        archived: [],
        columns: [
          column('backlog', 'backlog', ['mine']),
          column('progress', 'progress'),
          column('done', 'done'),
        ],
        bindings: {},
        receipts: {},
        positions: {},
      },
    },
  };
  Object.assign(tasks.bare, { sourceTodoId: 't1' });
  const file = join(dataDir, 'repo-tasks.json');
  const original = JSON.stringify(data);
  await writeFile(file, original);
  const load = async () => {
    const reg = new LiveSessionRegistry({ dataDir, bus, settings, log: ctx.log });
    await reg.load();
    return reg;
  };
  return { a, b, tasks, archived, file, original, load };
}

it('keeps tasks and chat links, drops the board and personal cards, and migrates once', async () => {
  const { a, b, tasks, archived, file, original, load } = await setup();
  const reg = await load();
  const { sourceTodoId: _, ...bare } = tasks.bare as typeof tasks.bare & { sourceTodoId?: string };
  const snapshot = reg.listTasks();
  expect(snapshot).toEqual({
    versions: { r: 14 },
    active: [tasks.linked, bare, tasks.done].map((task) => ({ repoId: 'r', task })),
    archived: archived.map((task) => ({ repoId: 'r', task })),
  });
  expect(reg.getRepoTask(a.id)).toEqual(tasks.linked);
  expect(reg.getRepoTask(b.id)).toBeUndefined();
  await reg.stopAll();

  expect(await readFile(file + '.v2', 'utf8').then(JSON.parse)).toEqual(JSON.parse(original));
  const migrated = await readFile(file, 'utf8');
  expect(JSON.parse(migrated)).toEqual({
    format: 3,
    repos: {
      r: {
        version: 14,
        tasks: { linked: tasks.linked, bare, done: tasks.done },
        archived,
        links: { [a.id]: 'linked' },
        unlinked: { newer: [b.id], older: [] },
      },
    },
  });
  const again = await load();
  expect(again.listTasks()).toEqual(snapshot);
  expect(await readFile(file, 'utf8')).toBe(migrated);
  await again.restoreTask('r', 9, 'newer');
  expect(again.getRepoTask(b.id)).toMatchObject({ id: 'newer', description: 'Parked', revision: 15 });
  expect(again.getRepoTask(a.id)?.id).toBe('linked');
  await again.stopAll();
});

it('refuses a missing store when the board file was kept', async () => {
  const { file, load } = await setup();
  await (await load()).stopAll();
  await unlink(file);
  const reg = await load();
  expect(() => reg.listTasks()).toThrow(/Restore/);
  await reg.stopAll();
  expect(await readJson(file, null)).toBeNull();
});

it('leaves a damaged board file untouched and tasks unavailable', async () => {
  const { a, file, original, load } = await setup();
  // A link to a task that is not there.
  const damaged = original.replace(`"${a.id}":"linked"`, `"${a.id}":"gone"`);
  expect(damaged).not.toBe(original);
  await writeFile(file, damaged);
  const reg = await load();
  expect(reg.get(a.id)?.id).toBe(a.id);
  expect(() => reg.listTasks()).toThrow(/repo-tasks.json/);
  await reg.stopAll();
  expect(await readFile(file, 'utf8')).toBe(damaged);
  expect(await readJson(file + '.v2', null)).toBeNull();
});
