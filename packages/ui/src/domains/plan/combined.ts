import {
  type BoardColumn,
  type BoardTask,
  emptyTaskBoard,
  type RecentRepo,
  type RepoTaskSnapshot,
  type TaskBoard,
} from '@aieditor/shared';

// Layouts share the same snapshot as the tasks. Only the presentation combines
// columns. Mutations always use an individual board and its own revision.
export function combineBoards(base: TaskBoard, snapshot?: RepoTaskSnapshot, label?: (id: string) => string) {
  // A single-board refresh can arrive before or after a transfer snapshot.
  // Never mix independently fetched owners when composing All.
  const seed = snapshot ? emptyTaskBoard(base.repoId) : base;
  const boards = new Map<string, TaskBoard>([[base.repoId, seed]]);
  for (const layout of snapshot?.boards ?? []) {
    boards.set(layout.repoId, { ...layout, tasks: {}, archived: [] });
  }
  for (const { repoId, task } of snapshot?.active ?? []) {
    const board = boards.get(repoId);
    if (board && task.id) board.tasks[task.id] = task as BoardTask;
  }
  for (const { repoId, task } of snapshot?.archived ?? []) {
    const board = boards.get(repoId);
    if (board && task.id) board.archived.push(task as BoardTask);
  }
  const owners = new Map<string, TaskBoard>();
  const columns = new Map<string, BoardColumn>();
  const tasks: TaskBoard['tasks'] = {};
  const archived: BoardTask[] = [];
  for (const board of boards.values()) {
    for (const column of board.columns) {
      const lane = columns.get(column.id);
      if (lane) lane.taskIds.push(...column.taskIds);
      else
        columns.set(column.id, {
          ...column,
          taskIds: [...column.taskIds],
          name: label && column.role === 'custom' ? column.name + ' · ' + label(board.repoId) : column.name,
        });
    }
    for (const task of [...Object.values(board.tasks), ...board.archived]) owners.set(task.id, board);
    Object.assign(tasks, board.tasks);
    archived.push(...board.archived);
  }
  const primary = boards.get(base.repoId) ?? base;
  return {
    primary,
    board: { ...primary, tasks, archived, columns: [...columns.values()] },
    owner: (id: string) => owners.get(id) ?? primary,
  };
}

export function checkoutFor(id: string, repos: RecentRepo[], scope?: string) {
  const matches = (r: RecentRepo) => r.id === id || r.mainRepoId === id;
  return (
    repos.find((r) => r.id === scope && matches(r)) ?? repos.find((r) => r.id === id) ?? repos.find(matches)
  );
}
