import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DESKTOP_ONLY_TOPICS } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import { issuePage } from '../src/modules/git/pullRequest.ts';
import { registerPlan } from '../src/modules/plan/index.ts';
import { device, testContext } from './support/context.ts';

const note = () => ({
  id: randomUUID(),
  text: '  Æ\n\n💡 literal **test**\n ',
  tags: ['Hello', 'hello'],
  revision: 0,
});
const issue = { number: 8, url: 'https://github.com/acme/app/issues/8', title: 'First', id: 'node123' };
const source = { searchId: randomUUID(), github: 'acme/app', limit: 1, query: '' };

it('pairs phones with note metadata and body on demand, and to-dos while protecting policy', async () => {
  const { ctx, router, events, call, dataDir } = await testContext();
  registerPlan(router, ctx, async () => []);
  const p = note();
  expect(await call('plan.saveNote', p, device)).toMatchObject({
    ok: true,
    result: { revision: 1, tags: ['hello'], text: p.text },
  });
  expect(events.at(-1)).toMatchObject({ topic: 'plan.notes', data: { upsert: [{ title: 'Æ' }] } });
  expect(JSON.stringify(events)).not.toContain('"text":');
  expect(await call('plan.listNotes', { query: 'LITERAL' }, device)).toMatchObject({
    ok: true,
    result: [{ id: p.id }],
  });
  expect(await call('plan.readNote', { id: p.id }, device)).toMatchObject({
    ok: true,
    result: { text: p.text },
  });
  const todo = note();
  expect(await call('plan.saveTodo', todo, device)).toMatchObject({ ok: true });
  expect(await call('plan.listTodos', {}, device)).toMatchObject({ ok: true, result: [{ id: todo.id }] });
  expect(await call('plan.promote', { id: todo.id, revision: 1, repoId: '' }, device)).toMatchObject({
    ok: true,
  });
  for (const method of [
    'plan.deleteTodos',
    'plan.setAccess',
    'plan.importIssues',
    'plan.access',
    'git.listIssues',
  ] as const)
    expect(await call(method, {}, device)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(DESKTOP_ONLY_TOPICS.has('plan.todos')).toBe(false);
  expect(DESKTOP_ONLY_TOPICS.has('plan.access')).toBe(true);
  const again = await testContext({ dataDir });
  expect(again.ctx.plan.readNote(p.id).text).toBe(p.text);
});
it('serializes simultaneous edits and rejects stale archive purges as a unit', async () => {
  const {
    ctx: { plan },
  } = await testContext();
  const a = note(),
    b = note();
  const results = await Promise.allSettled([plan.save('notes', a), plan.save('notes', a)]);
  expect(results.map((x) => x.status)).toEqual(['fulfilled', 'rejected']);
  await plan.save('notes', b);
  const selected = [a, b].map(({ id }) => ({ id, revision: 2 }));
  for (const { id } of selected) await plan.archive('notes', { id, revision: 1, archived: true });
  await expect(plan.save('notes', { ...a, revision: 2 })).rejects.toMatchObject({ code: 'conflict' });
  await plan.archive('notes', { id: b.id, revision: 2, archived: false });
  await expect(plan.purge('notes', selected)).rejects.toMatchObject({ code: 'conflict' });
  expect(plan.notes()).toHaveLength(2);
  await plan.purge('notes', selected.slice(0, 1));
  expect(plan.notes().map((n) => n.id)).toEqual([b.id]);
});
it('checks grants in the write queue and preserves separate repository policy after restart', async () => {
  const {
    ctx: { plan },
    dataDir,
  } = await testContext();
  expect(() => plan.agentList('notes')).toThrow();
  expect(plan.level('board', 'missing')).toBe('none');
  const policy = { revision: 0, repoId: 'repo', board: 'admin', notes: 'admin', todos: 'read' } as const;
  await plan.setAccess(policy);
  const n = await plan.save('notes', note(), true);
  expect(plan.agentList('notes')).toHaveLength(1);
  await expect(plan.save('todos', note(), true)).rejects.toMatchObject({ code: 'forbidden' });
  const revoke = plan.setAccess({ ...policy, revision: 1, notes: 'read', repoId: 'other', board: 'none' });
  const queued = plan.archive('notes', { id: n.id, revision: 1, archived: true }, true);
  await revoke;
  await expect(queued).rejects.toMatchObject({ code: 'forbidden' });
  await expect(plan.setAccess(policy)).rejects.toMatchObject({ code: 'conflict' });
  const again = await testContext({ dataDir });
  expect(again.ctx.plan.level('board', 'repo')).toBe('admin');
  expect(again.ctx.plan.level('board', 'other')).toBe('none');
  expect(again.ctx.plan.level('notes')).toBe('read');
  expect(() => again.ctx.plan.agentList('notes', '', true)).toThrow();
});
it('imports one validated issue by host and node ID and preserves local edits across renames', async () => {
  const {
    ctx: { plan },
  } = await testContext();
  const page = issuePage(JSON.stringify([issue, issue]), source);
  expect(page.more).toBe(true);
  expect(() => issuePage(JSON.stringify([{ ...issue, url: 'https://elsewhere.test/' }]), source)).toThrow();
  expect(await plan.importIssues({ ...page, repoId: 'linked' })).toEqual({ added: 1, skipped: 0 });
  const [todo] = plan.todos();
  if (!todo) throw Error();
  await plan.save('todos', { id: todo.id, revision: 1, tags: [], text: 'Edited' });
  expect(
    await plan.importIssues({ issues: page.issues.map((i) => ({ ...i, repo: 'acme/renamed' })) }),
  ).toEqual({ added: 0, skipped: 1 });
  expect(plan.todos()[0]).toMatchObject({ text: 'Edited', repoId: 'linked' });
});
it('resumes interrupted promotion in the same repository without duplicating cards', async () => {
  const {
    ctx: { plan },
    sessions,
    dataDir,
  } = await testContext();
  const item = await plan.save('todos', { ...note(), text: 'First' });
  const p = { id: item.id, revision: 1, repoId: 'repo' };
  await expect(plan.promote(p, sessions, true)).rejects.toMatchObject({ code: 'forbidden' });
  const create = sessions.createBoardTask.bind(sessions);
  vi.spyOn(sessions, 'createBoardTask').mockImplementationOnce(async (input) => {
    await create(input);
    throw Error('interrupt');
  });
  await expect(plan.promote(p, sessions)).rejects.toThrow('interrupt');
  const resumed = (await testContext({ dataDir })).ctx.plan;
  await expect(resumed.promote({ ...p, repoId: 'other' }, sessions)).rejects.toMatchObject({
    code: 'conflict',
  });
  const result = await resumed.promote(p, sessions);
  expect(Object.keys(sessions.board('repo').tasks)).toEqual([result.taskId]);
  expect(resumed.todos()[0]?.taskId).toBe(result.taskId);
});
it('never overwrites corrupt personal data on startup', async () => {
  const {
    ctx: { plan },
    dataDir,
  } = await testContext();
  await plan.save('notes', note());
  const path = join(dataDir, 'plan', 'notes.json');
  await writeFile(path, '{"bad":1}');
  await expect(testContext({ dataDir })).rejects.toThrow();
  expect(await readFile(path, 'utf8')).toBe('{"bad":1}');
});

it('exposes hidden formatting in issue titles and rejects mismatched manual import metadata', async () => {
  const { ctx, router, call } = await testContext();
  registerPlan(router, ctx, async () => []);
  const row = issuePage(JSON.stringify([{ ...issue, title: 'Check\u202e \u200bthis\nissue' }]), source)
    .issues[0]!;
  expect(row.title).toBe('Check[U+202E] [U+200B]this issue');
  const long = issuePage(JSON.stringify([{ ...issue, title: '\u200B'.repeat(160) }]), source);
  expect(long.issues[0]?.title).toHaveLength(500);
  expect(await call('plan.importIssues', { issues: [{ ...row, repo: 'other/repo' }] })).toMatchObject({
    ok: false,
  });
  expect(ctx.plan.todos()).toEqual([]);
});

it('refuses a personal Board grant even for the desktop', async () => {
  const { ctx, router, call, events } = await testContext();
  registerPlan(router, ctx, async () => []);
  expect(
    await call('plan.setAccess', {
      repoId: '~personal',
      revision: 0,
      board: 'admin',
      notes: 'none',
      todos: 'none',
    }),
  ).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(ctx.plan.access.revision).toBe(0);
  expect(events.some((e) => e.topic === 'plan.access')).toBe(false);
  expect(
    await call('plan.setAccess', {
      repoId: 'repo',
      revision: 0,
      board: 'admin',
      notes: 'none',
      todos: 'none',
    }),
  ).toMatchObject({ ok: true, result: { boards: { repo: 'admin' } } });
  expect(events.at(-1)?.topic).toBe('plan.access');
});
it('resumes a recorded promotion when its checkout no longer exists', async () => {
  const { ctx, router, call, sessions } = await testContext();
  registerPlan(router, ctx, async () => []);
  const item = await ctx.plan.save('todos', { ...note(), text: 'Retry me' });
  vi.spyOn(sessions, 'createBoardTask').mockRejectedValueOnce(Error('interrupted'));
  const p = { id: item.id, revision: 1, repoId: 'main' };
  await expect(ctx.plan.promote(p, sessions, false, 'removed')).rejects.toThrow('interrupted');
  expect(await call('plan.promote', p)).toMatchObject({ ok: true });
  expect(Object.values(sessions.board('main').tasks)).toHaveLength(1);
});

it('serves older notes with their intended lines and leaves the file alone until an edit', async () => {
  const { dataDir } = await testContext();
  const file = join(dataDir, 'plan', 'notes.json');
  const old = {
    ...note(),
    tags: [],
    text: 'Kinslope:\u2028\nBillback:\n\u2028Taskie: Done',
    revision: 71,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
  };
  await mkdir(join(dataDir, 'plan'), { recursive: true });
  const stored = JSON.stringify({ version: 1, rows: [old] });
  await writeFile(file, stored);
  const { ctx } = await testContext({ dataDir });
  expect(ctx.plan.readNote(old.id)).toMatchObject({
    text: 'Kinslope:\nBillback:\nTaskie: Done',
    revision: 71,
  });
  expect(await readFile(file, 'utf8')).toBe(stored);
});

it('neither writes nor announces a save that changes nothing', async () => {
  const { ctx, events } = await testContext();
  const p = note();
  const saved = await ctx.plan.save('notes', p);
  const sent = events.length;
  expect(await ctx.plan.save('notes', { ...p, revision: 1 })).toEqual(saved);
  expect(events).toHaveLength(sent);
  expect(await ctx.plan.save('notes', { ...p, revision: 1, text: 'new' })).toMatchObject({ revision: 2 });
  expect(events).toHaveLength(sent + 1);
});
