import type { BoardColumn, BoardTask, MethodParams, TaskBoard } from '@aieditor/shared';

export type BoardChange = MethodParams<'session.changeBoard'>['change'];
export type Move = Extract<BoardChange, { kind: 'move' }>;
export function moveCard(
  task: BoardTask,
  column: BoardColumn,
  boardRevision: number,
  beforeId?: string,
): Move {
  return {
    kind: 'move',
    taskId: task.id,
    revision: task.revision,
    columnId: column.id,
    boardRevision,
    beforeId,
  };
}
export function stepCard(task: BoardTask, column: BoardColumn, revision: number, direction: -1 | 1) {
  const ids = column.taskIds;
  const from = ids.indexOf(task.id);
  if (from < 0 || !ids[from + direction]) return;
  return moveCard(task, column, revision, ids[direction === 1 ? from + 2 : from - 1]);
}
export function dropBefore(ids: string[], moving: string, over: string | undefined, after: boolean) {
  const rest = ids.filter((id) => id !== moving);
  return over === moving ? ids[ids.indexOf(moving) + 1] : over && after ? rest[rest.indexOf(over) + 1] : over;
}
export function reorder<T>(list: T[], index: number, direction: -1 | 1) {
  const next = list.slice();
  const item = next[index];
  if (item === undefined || next[index + direction] === undefined) return list;
  next.splice(index, 1);
  next.splice(index + direction, 0, item);
  return next;
}

export function retryMove(task: BoardTask, board: Pick<TaskBoard, 'revision' | 'columns'>, previous: Move) {
  const column = board.columns.find((c) => c.id === previous.columnId);
  if (!column || (previous.beforeId && !column.taskIds.includes(previous.beforeId))) return;
  return moveCard(task, column, board.revision, previous.beforeId);
}

export function cardText(task: BoardTask) {
  return [task.title, task.description, ...task.criteria.map((c) => `- ${c.text}`)]
    .filter(Boolean)
    .join('\n');
}

export function openingPrompt(task: BoardTask) {
  return task.sourceUrl ? '' : cardText(task);
}
