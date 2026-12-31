import type { SessionSummary, SessionTask } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { change, newItem, reposWithoutChats, type TaskFields, taskStatus, tasksIn } from './task.ts';

const item = (text: string, met = false) => ({ text, met, evidence: met ? 'seen' : '' });
const task = (over: Partial<SessionTask> = {}): SessionTask => ({
  id: 't',
  title: 'Charts',
  criteria: [item('a', true), item('b'), item('c')],
  completed: false,
  revision: 1,
  sessionIds: [],
  ...over,
});
const texts = (t: TaskFields) => t.criteria.map((c) => c.text).join('');

it('counts what is done and names the next open item', () => {
  expect(taskStatus(task())).toMatchObject({ count: 1, total: 3, next: { text: 'b' }, ready: false });
  expect(taskStatus(task({ criteria: [item('a', true)] }))).toMatchObject({ next: undefined, ready: true });
  expect(taskStatus(task({ criteria: [] }))).toMatchObject({ total: 0, ready: false });
});

it('splits one repository’s tasks into open and finished', () => {
  const done = task({ id: 'd', completed: true });
  const all = [
    { repoId: 'r', task: task() },
    { repoId: 'r', task: done },
    { repoId: 'other', task: task({ id: 'x' }) },
  ];
  expect(tasksIn('r', all)).toEqual({ open: [task()], finished: [done] });
});

it('lists a repository for its open tasks only when no visible chat leads to them', () => {
  const chat = (over: Partial<SessionSummary>) =>
    ({ id: 'c', origin: 'user', state: 'idle', repoId: 'r', ...over }) as SessionSummary;
  const active = [{ repoId: 'r', task: task() }];
  expect(reposWithoutChats([chat({})], active).size).toBe(0);
  // A worktree opened as a project of its own shows the same list.
  expect(reposWithoutChats([chat({ repoId: 'wt', taskRepoId: 'r' })], active).size).toBe(0);
  for (const sessions of [[], [chat({ archived: true })], [chat({ repoId: 'other' })]])
    expect([...reposWithoutChats(sessions, active)]).toEqual(['r']);
  expect(reposWithoutChats([], [{ repoId: 'r', task: task({ completed: true }) }]).size).toBe(0);
});

it('changes one thing and keeps the rest, old evidence included', () => {
  const t = task();
  expect(change.tick(1, 'b', true)(t).criteria[1]).toEqual({ ...item('b'), met: true });
  expect(change.text(0, 'a', 'A')(t).criteria[0]).toEqual({ ...item('a', true), text: 'A' });
  expect(texts(change.remove(1, 'b')(t))).toBe('ac');
  expect(texts(change.insert(1, item('x'))(t))).toBe('axbc');
  expect(change.add('d')(t).criteria.at(-1)).toEqual(newItem('d'));
  expect(change.title('Maps')(t)).toMatchObject({ title: 'Maps', criteria: t.criteria });
});

it('finds an item again when the list changed on another device', () => {
  const moved = task({ criteria: [item('new'), item('a'), item('b')] });
  expect(
    change
      .tick(
        1,
        'b',
        true,
      )(moved)
      .criteria.map((c) => c.met),
  ).toEqual([false, false, true]);
  expect(change.remove(0, 'gone')(moved)).toBe(moved);
  // The same words twice: the place decides.
  const twins = task({ criteria: [item('a'), item('a')] });
  expect(
    change
      .tick(
        1,
        'a',
        true,
      )(twins)
      .criteria.map((c) => c.met),
  ).toEqual([false, true]);
});
