import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readJson, writeJson } from '../src/core/jsonFile.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { testContext } from './support/context.ts';

const fields = {
  title: 'Search',
  criteria: [{ text: 'Filter results', met: true, evidence: 'tested' }],
  completed: false,
};

it('snapshots legacy data before conversion and recovers identical IDs after rollback', async () => {
  const { ctx, bus, dataDir, settings } = await testContext();
  const file = join(dataDir, 'repo-tasks.json');
  const previous = {
    r: {
      current: { ...fields, revision: 9, sessionIds: [] },
      archived: [{ ...fields, completed: true, sessionIds: [], revision: 5 }],
    },
    other: { revision: 7 },
  };
  await writeJson(file, previous);
  async function load() {
    const reg = new LiveSessionRegistry({ bus, dataDir, settings, log: ctx.log });
    await reg.load();
    await reg.stopAll();
    return reg;
  }
  const migrated = (await load()).listTasks();
  const backup = await readJson(file + '.v1', null);
  expect(backup).toEqual(previous);
  expect(migrated.versions).toEqual({ r: 9, other: 7 });
  expect(migrated.archived[0]?.task.revision).toBe(5);
  await writeJson(file, backup);
  expect((await load()).listTasks()).toEqual(migrated);
  await unlink(file);
  const missing = await load();
  expect(() => missing.listTasks()).toThrow(/Restore/);
});

it('restores a per-chat import from the v1 backup without the original chat task', async () => {
  const { ctx, dataDir, sessions } = await testContext();
  const s = await sessions.create({ repoId: 'repo', cwd: dataDir, provider: 'codex', backend: 'codex-acp' });
  const file = join(dataDir, 'repo-tasks.json');
  const chat = join(dataDir, 'sessions', s.id + '.json');
  const task = { ...fields, revision: 7, sessionIds: [s.id] };
  await writeJson(chat, { summary: { ...s, task }, items: [] });
  const load = async () => {
    const reg = new LiveSessionRegistry({ bus: ctx.bus, dataDir, settings: ctx.settings, log: ctx.log });
    await reg.load();
    const result = reg.listTasks();
    await reg.stopAll();
    return result;
  };
  const before = await load();
  expect(before.active).toHaveLength(1);
  const backup = await readJson(file + '.v1', null);
  await writeJson(chat, { summary: s, items: [] });
  await writeJson(file, backup);
  expect(await load()).toEqual(before);
});
