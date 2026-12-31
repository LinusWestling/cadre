import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { registerPlan } from '../src/modules/plan/index.ts';
import { device, testContext } from './support/context.ts';

const item = (text = 'First') => ({ id: randomUUID(), text, tags: [] as string[], revision: 0 });

it('starts new notes and to-dos unlinked and keeps an explicit repository link', async () => {
  const {
    ctx: { plan },
  } = await testContext();
  expect((await plan.save('notes', item())).repoId).toBeNull();
  expect((await plan.save('todos', { ...item(), text: 'Personal' })).repoId).toBeNull();
  const linked = await plan.save('notes', { ...item(), repoId: 'repo' });
  expect(linked.repoId).toBe('repo');
  const linkedTodo = await plan.save('todos', { ...item(), text: 'Linked', repoId: 'repo' });
  expect(linkedTodo.repoId).toBe('repo');
  expect(plan.notes().find((n) => n.id === linked.id)?.repoId).toBe('repo');
  expect(plan.todos().map((t) => t.repoId)).toEqual([null, 'repo']);
});

it('preserves the link on an update that omits it, unlinks on null and relinks elsewhere', async () => {
  const {
    ctx: { plan },
  } = await testContext();
  const note = await plan.save('notes', { ...item(), repoId: 'repo' });
  const kept = await plan.save('notes', { id: note.id, revision: note.revision, text: 'Edited', tags: [] });
  expect(kept).toMatchObject({ revision: 2, repoId: 'repo', text: 'Edited' });
  const moved = await plan.save('notes', {
    id: note.id,
    revision: 2,
    text: 'Edited',
    tags: [],
    repoId: 'other',
  });
  expect(moved.repoId).toBe('other');
  const unlinked = await plan.save('notes', {
    id: note.id,
    revision: 3,
    text: 'Edited',
    tags: [],
    repoId: null,
  });
  expect(unlinked.repoId).toBeNull();
  const todo = await plan.save('todos', { ...item(), text: 'Task', repoId: 'repo' });
  const edited = await plan.save('todos', { id: todo.id, revision: 1, text: 'Task 2', tags: [] });
  expect(edited.repoId).toBe('repo');
  expect(
    (await plan.save('todos', { id: todo.id, revision: 2, text: 'Task 2', tags: [], repoId: null })).repoId,
  ).toBeNull();
});

it('keeps the link through archiving, summaries, events and a restart', async () => {
  const { ctx, router, call, events, dataDir } = await testContext();
  registerPlan(router, ctx, async () => []);
  const saved = await call('plan.saveNote', { ...item(), repoId: 'repo' }, device);
  expect(saved).toMatchObject({ ok: true, result: { repoId: 'repo', revision: 1 } });
  expect(events.at(-1)).toMatchObject({
    topic: 'plan.notes',
    data: { upsert: [{ repoId: 'repo' }] },
  });
  const id = (saved as { result: { id: string } }).result.id;
  const archived = await call('plan.archiveNote', { id, revision: 1, archived: true }, device);
  expect(archived).toMatchObject({ ok: true, result: { repoId: 'repo', archivedAt: expect.any(Number) } });
  const restored = await call('plan.archiveNote', { id, revision: 2, archived: false }, device);
  expect(restored).toMatchObject({ ok: true, result: { repoId: 'repo', archivedAt: null } });
  const listed = await call('plan.listNotes', {}, device);
  expect(listed).toMatchObject({ ok: true, result: [{ id, repoId: 'repo' }] });
  const again = await testContext({ dataDir });
  expect(again.ctx.plan.readNote(id).repoId).toBe('repo');
});

it('rejects a malformed link without touching the stored item', async () => {
  const { ctx, router, call } = await testContext();
  registerPlan(router, ctx, async () => []);
  const saved = await call('plan.saveNote', { ...item(), repoId: 'repo' }, device);
  const id = (saved as { result: { id: string } }).result.id;
  expect(
    await call('plan.saveNote', { id, revision: 1, text: 'x', tags: [], repoId: '' }, device),
  ).toMatchObject({
    ok: false,
  });
  expect(ctx.plan.readNote(id)).toMatchObject({ revision: 1, repoId: 'repo', text: item().text });
});
