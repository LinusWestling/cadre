import type { PlanTodo, RepoInfo } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { FakeApi } from '../../../test/support/fakeApi.ts';
import { promoteTodo, promotionDestination } from './promote.ts';

const todo: PlanTodo = {
  id: 'a',
  revision: 2,
  text: 'Old title',
  tags: [],
  createdAt: 0,
  updatedAt: 0,
  archivedAt: null,
};
const project = {
  id: 'repo',
  kind: 'repo',
  path: '/tmp/repo',
  name: 'repo',
  isWorktree: false,
  mainPath: '/tmp/repo',
  head: { branch: 'main', oid: null, upstream: null, ahead: 0, behind: 0 },
} as RepoInfo;
function setup() {
  const api = new FakeApi();
  api.state = 'open';
  api.answer('plan.saveTodo', (p) => ({ ...todo, ...p, revision: p.revision + 1 }));
  api.answer('repo.get', () => project);
  api.answer('plan.promote', () => ({ taskId: 'task' }));
  return api;
}

it('saves unsaved edits first and creates the task from the revision that save acknowledged', async () => {
  const api = setup();
  const result = await promoteTodo(api, todo, 'repo', { text: 'New title', tags: ['plan'] });
  expect(api.calls.map((call) => call.method)).toEqual(['plan.saveTodo', 'repo.get', 'plan.promote']);
  expect(api.calls[0]?.params).toEqual({ id: 'a', revision: 2, text: 'New title', tags: ['plan'] });
  expect(api.calls[2]?.params).toEqual({ id: 'a', revision: 3, repoId: 'repo' });
  expect(result.taskId).toBe('task');
  expect(result.saved).toMatchObject({ revision: 3, text: 'New title', tags: ['plan'] });
});

it('creates nothing when the to-do cannot be saved, so the editor keeps its draft', async () => {
  const api = setup();
  api.answer('plan.saveTodo', () => {
    throw new Error('offline');
  });
  await expect(promoteTodo(api, todo, 'repo', { text: 'New title', tags: [] })).rejects.toThrow('offline');
  expect(api.calls.map((call) => call.method)).toEqual(['plan.saveTodo']);
});

it('promotes an untouched to-do without writing it again', async () => {
  const api = setup();
  const result = await promoteTodo(api, todo, 'repo');
  expect(api.calls.map((call) => call.method)).toEqual(['repo.get', 'plan.promote']);
  expect(api.calls[1]?.params).toEqual({ id: 'a', revision: 2, repoId: 'repo' });
  expect(result.saved).toBeUndefined();
});

it('retains the saved revision if the project lookup fails before promotion', async () => {
  const api = setup();
  api.answer('repo.get', () => {
    throw Error('offline');
  });
  const draft = { text: 'New title', tags: [] };
  let base = todo;
  await expect(
    promoteTodo(api, todo, 'repo', draft, (saved) => {
      base = saved;
    }),
  ).rejects.toThrow('offline');
  expect(base.revision).toBe(3);
  api.answer('repo.get', () => project);
  await promoteTodo(api, base, 'repo');
  expect(api.callsOf('plan.saveTodo')).toBe(1);
  expect(api.calls.at(-1)?.params).toEqual({ id: 'a', revision: 3, repoId: 'repo' });
});

it('creates a personal task without looking a project up', async () => {
  const api = setup();
  const result = await promoteTodo(api, todo, '');
  expect(api.calls.map((call) => call.method)).toEqual(['plan.promote']);
  expect(api.calls[0]?.params).toEqual({ id: 'a', revision: 2, repoId: '' });
  expect(result.project).toBeUndefined();
  expect(result.taskId).toBe('task');
});

it('carries an edited repository link into the save before promotion', async () => {
  const api = setup();
  await promoteTodo(api, todo, 'repo', { text: 'New title', tags: [], repoId: null });
  expect(api.calls[0]?.params).toEqual({ id: 'a', revision: 2, text: 'New title', tags: [], repoId: null });
  expect(api.calls[2]?.params).toEqual({ id: 'a', revision: 3, repoId: 'repo' });
});

it('retries the recorded checkout, including the personal board', () => {
  expect(promotionDestination({ ...todo, target: '~personal' })).toBe('');
  expect(promotionDestination({ ...todo, target: 'main', checkout: 'tree' })).toBe('main');
  expect(promotionDestination(todo)).toBe('');
});

it('labels a retry by its available checkout while always submitting the verified owner', async () => {
  const api = setup();
  const pending = { ...todo, target: 'main', checkout: 'tree' };
  expect(promotionDestination(pending, [{ id: 'main' }])).toBe('main');
  expect(promotionDestination(pending, [{ id: 'tree' }])).toBe('tree');
  await promoteTodo(api, pending, 'tree');
  expect(api.calls.map((c) => c.method)).toEqual(['plan.promote']);
  expect(api.calls[0]?.params).toMatchObject({ repoId: 'main' });
});
