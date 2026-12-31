import type { BoardColumn, BoardTask, TaskBoard } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { boardStores } from '../../domains/sessions/data.ts';
import { cardText, dropBefore, moveCard, openingPrompt, reorder, retryMove, stepCard } from './board.ts';

const task: BoardTask = {
  id: 'b',
  revision: 7,
  title: 'Two',
  completed: false,
  criteria: [],
  sessionIds: [],
};
const col: BoardColumn = { id: 'custom', name: 'QA', role: 'custom', taskIds: ['a', 'b', 'c', 'd'] };
it('keyboard and pointer moves use the same neighbor after removing the source', () => {
  for (const dir of [-1, 1] as const) {
    const target = dir === 1 ? 'c' : 'a';
    const before = dropBefore(col.taskIds, task.id, target, dir === 1);
    expect(stepCard(task, col, 8, dir)).toEqual(moveCard(task, col, 8, before));
  }
  expect(dropBefore(col.taskIds, 'b', 'b', true)).toBe('c');
  expect(stepCard({ ...task, id: 'a' }, col, 8, -1)).toBeUndefined();
  expect(stepCard({ ...task, id: 'd' }, col, 8, 1)).toBeUndefined();
  expect(stepCard({ ...task, id: 'c' }, col, 8, 1)?.beforeId).toBeUndefined();
  expect(reorder(col.taskIds, 1, -1)).toEqual(['b', 'a', 'c', 'd']);
  expect(reorder(col.taskIds, 0, -1)).toBe(col.taskIds);
});
it('replays a newer board over a delayed checkout read, ignores duplicates and reloads after reconnect', async () => {
  const api = new FakeApi();
  const board = (version: number): TaskBoard => ({
    repoId: 'root',
    version,
    revision: 1,
    columns: [{ ...col, taskIds: ['b'] }],
    tasks: { b: { ...task, revision: version } },
    archived: [],
    bindings: {},
  });
  const event = (v: number, repoId = 'root') => {
    const { tasks, archived, ...layout } = board(v);
    api.emit('session.tasksChanged', {
      boards: [{ ...layout, repoId }],
      active: [{ repoId, task: tasks.b! }],
      archived: [],
    });
  };
  let reply!: (b: TaskBoard) => void;
  api.answer(
    'session.board',
    () =>
      new Promise<TaskBoard>((resolve) => {
        reply = resolve;
      }),
  );
  api.setState('open');
  const store = boardStores(api, 'checkout');
  const stop = store.subscribe(() => {});
  event(8);
  reply(board(7));
  await flush();
  expect(store.getSnapshot().data).toEqual(board(8));
  const current = store.getSnapshot().data;
  event(8);
  event(7);
  event(9, 'other');
  expect(store.getSnapshot().data).toBe(current);
  api.setState('offline');
  api.setState('open');
  reply(board(10));
  await flush();
  expect(store.getSnapshot().data).toEqual(board(10));
  stop();
  expect(api.listeners('session.tasksChanged')).toBe(0);
});

it('only retries a move against a destination that still contains the selected neighbor', () => {
  const move = moveCard(task, col, 8, 'd');
  const board = { revision: 10, columns: [col] };
  expect(retryMove(task, board, move)).toEqual({ ...move, boardRevision: 10 });
  expect(retryMove(task, { ...board, columns: [] }, move)).toBeUndefined();
  expect(retryMove(task, { ...board, columns: [{ ...col, taskIds: ['c'] }] }, move)).toBeUndefined();
});

it('keeps external card contents out of the opening prompt even for legacy links', () => {
  expect(openingPrompt(task)).toBe('Two');
  expect(
    openingPrompt({ ...task, description: 'External', sourceUrl: 'https://github.com/acme/app/issues/1' }),
  ).toBe('');
});

it('copies a card including its description and criteria without exposing internal evidence or changing agent prompts', () => {
  const card = {
    ...task,
    sourceUrl: 'https://github.com/acme/app/issues/1',
    description: 'Details',
    criteria: [{ text: 'Check the link', met: true, evidence: 'internal' }],
  };
  expect(cardText(card)).toBe('Two\nDetails\n- Check the link');
  expect(cardText(task)).toBe('Two');
  expect(openingPrompt(card)).toBe('');
});

import { checkoutFor, combineBoards } from './combined.ts';

it('combines lanes without sharing ordering, archived ownership or revisions', () => {
  const base: TaskBoard = {
    repoId: 'personal',
    tasks: { b: task },
    archived: [],
    columns: [{ ...col, role: 'backlog', id: 'backlog', taskIds: ['b'] }],
    bindings: {},
    version: 4,
    revision: 2,
  };
  const layout = {
    repoId: 'app',
    revision: 17,
    version: 20,
    bindings: {},
    columns: [
      { ...base.columns[0]!, taskIds: ['a'] },
      { ...col, taskIds: [] },
    ],
  };
  const result = combineBoards(
    base,
    {
      boards: [base, layout],
      active: [
        { repoId: base.repoId, task },
        { repoId: 'app', task: { ...task, id: 'a' } },
      ],
      archived: [{ repoId: 'app', task: { ...task, id: 'z' } }],
    },
    (id) => id,
  );
  expect(result.board.columns[0]?.taskIds).toEqual(['b', 'a']);
  expect(result.board.columns[1]?.name).toBe('QA · app');
  expect(result.owner('a').revision).toBe(17);
  expect(result.owner('z').repoId).toBe('app');
  const stale = combineBoards(base, {
    boards: [{ ...layout, columns: [{ ...layout.columns[0]!, taskIds: ['b'] }] }],
    active: [{ repoId: 'app', task }],
    archived: [],
  });
  expect(stale.board.columns[0]?.taskIds).toEqual(['b']);
  expect(stale.owner('b').repoId).toBe('app');
  expect(result.owner('b').columns[0]?.taskIds).toEqual(['b']);
});

it('keeps an addressable worktree for an unopened main checkout', () => {
  const tree = { id: 'linked', mainRepoId: 'main', path: '/tree', name: 'tree', lastOpenedAt: '' };
  expect(checkoutFor('main', [tree])).toBe(tree);
  expect(checkoutFor('main', [{ ...tree, id: 'main' }, tree], 'linked')).toBe(tree);
  expect(checkoutFor('other', [tree])).toBeUndefined();
});
