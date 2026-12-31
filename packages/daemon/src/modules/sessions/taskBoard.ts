import { randomUUID } from 'node:crypto';
import {
  type BoardColumn,
  type BoardTask,
  type ParsedParams,
  type RepoTaskSnapshot,
  type SessionTask,
  TASK_LIMITS,
  type TaskBoard,
} from '@aieditor/shared';
import { fail } from '../../core/errors.ts';

export interface RepoTasks extends TaskBoard {
  // A chat-created or migrated singleton remains visible until another card is introduced.
  sharedId?: string;
  positions: Record<string, { columnId: string; index: number; parents: string[] }>;
  receipts: Record<string, string>;
}
export type TaskChange = (board: RepoTasks, destination?: RepoTasks) => RepoTasks | undefined;
export function blankBoard(repoId: string): RepoTasks {
  return {
    repoId,
    version: 0,
    revision: 0,
    columns: [
      { id: 'backlog', name: 'Backlog', role: 'backlog', taskIds: [] },
      { id: 'progress', name: 'In progress', role: 'progress', taskIds: [] },
      { id: 'review', name: 'Review', role: 'review', taskIds: [] },
      { id: 'done', name: 'Done', role: 'done', taskIds: [] },
    ],
    tasks: {},
    archived: [],
    bindings: {},
    positions: {},
    receipts: {},
  };
}
export function boardView({
  repoId,
  revision,
  version,
  columns,
  tasks,
  bindings,
  archived,
}: RepoTasks): TaskBoard {
  return { repoId, revision, version, columns, tasks, bindings, archived };
}
export function taskSnapshot(records: Map<string, RepoTasks>): RepoTaskSnapshot {
  const boards: NonNullable<RepoTaskSnapshot['boards']> = [];
  const snapshot: RepoTaskSnapshot = { active: [], archived: [], boards };
  for (const board of records.values()) {
    const { tasks, archived, ...layout } = boardView(board);
    boards.push(layout);
    for (const task of Object.values(tasks)) snapshot.active.push({ repoId: board.repoId, task });
    for (const task of archived) snapshot.archived.push({ repoId: board.repoId, task });
  }
  return snapshot;
}
export function linkedTask(board: RepoTasks, parent: string) {
  const id = board.bindings[parent] ?? board.sharedId;
  return id ? board.tasks[id] : undefined;
}
const conflict = (): never => fail('conflict', 'The task or board changed. Review it and try again.');
function target(board: RepoTasks, revision: number, id?: string) {
  const task = id ? board.tasks[id] : Object.values(board.tasks).find((t) => t.revision === revision);
  if (!task || task.revision !== revision) return conflict();
  return task;
}
function column(board: RepoTasks, id: string) {
  return board.columns.find((c) => c.id === id) ?? conflict();
}
function place(board: RepoTasks, id: string, dest?: BoardColumn, index?: number) {
  for (const c of board.columns) c.taskIds = c.taskIds.filter((other) => other !== id);
  if (dest) dest.taskIds.splice(index ?? dest.taskIds.length, 0, id);
  board.revision++;
}
function checkCompletion(task: SessionTask) {
  if (task.completed && task.criteria.some((c) => !c.met))
    fail('bad_request', 'Resolve all criteria before finishing.');
}
export function createCard(board: RepoTasks, p: ParsedParams<'session.createBoardTask'>) {
  const key = p.sourceTodoId ? 'todo:' + p.sourceTodoId : p.operationId ? 'op:' + p.operationId : undefined;
  if (key && board.receipts[key]) return { taskId: board.receipts[key], created: false };
  if (p.columnId && p.boardRevision !== board.revision) return conflict();
  const dest = column(board, p.columnId ?? 'backlog');
  const id = randomUUID();
  const task: BoardTask = {
    id,
    title: p.title,
    criteria: p.criteria ?? [],
    sessionIds: [],
    revision: ++board.version,
    completed: dest.role === 'done',
    ...(p.description ? { description: p.description } : {}),
    ...(p.sourceTodoId ? { sourceTodoId: p.sourceTodoId } : {}),
    ...(p.sourceUrl ? { sourceUrl: p.sourceUrl } : {}),
  };
  if (task.completed && !p.confirm) return conflict();
  checkCompletion(task);
  board.tasks[id] = task;
  delete board.sharedId;
  if (key) board.receipts[key] = id;
  place(board, id, dest, 0);
  return { taskId: id, created: true };
}
export function changeBoard(
  board: RepoTasks,
  change: ParsedParams<'session.changeBoard'>['change'],
  destination?: RepoTasks,
) {
  if (change.kind === 'edit' && change.transfer) {
    const { transfer, ...edit } = change;
    const task = target(board, change.revision, change.taskId);
    if (
      !destination ||
      !edit.move ||
      destination.repoId !== transfer.repoId ||
      destination.repoId === board.repoId ||
      board.revision !== transfer.sourceRevision ||
      task.sessionIds.length ||
      board.sharedId === task.id ||
      destination.tasks[task.id] ||
      destination.archived.some((t) => t.id === task.id)
    )
      return conflict();
    place(board, task.id);
    delete board.tasks[task.id];
    board.version++;
    destination.version = Math.max(destination.version, task.revision);
    destination.tasks[task.id] = task;
    delete destination.sharedId;
    changeBoard(destination, edit);
    return board;
  }

  if (change.kind === 'columns') {
    if (change.boardRevision !== board.revision) return conflict();
    const ids = new Set<string>(),
      names = new Set<string>();
    const columns = change.columns.map(({ id, name }): BoardColumn => {
      const c: BoardColumn = id ? column(board, id) : { id: randomUUID(), name, role: 'custom', taskIds: [] };
      if (ids.has(c.id) || names.has(name.toLowerCase()))
        return fail('bad_request', 'Give each column a unique name.');
      ids.add(c.id);
      names.add(name.toLowerCase());
      return { ...c, name };
    });
    for (const c of board.columns)
      if (!ids.has(c.id) && (c.taskIds.length || c.role === 'done' || c.role === 'backlog'))
        fail('bad_request', 'Keep Backlog, Done and all populated columns.');
    board.columns = columns;
    board.version++;
    board.revision++;
    return board;
  }
  const task = target(board, change.revision, change.taskId);
  const move = change.kind === 'move' ? change : change.move;
  if (change.kind === 'edit') {
    if (
      change.criteria.length > Math.max(TASK_LIMITS.criteria, task.criteria.length) ||
      (!change.criteria.length && task.sessionIds.length)
    )
      fail('bad_request', 'Check the number of criteria for this task.');
    task.title = change.title;
    task.criteria = change.criteria;
    task.description = change.description ?? '';
  }
  board.version++;
  if (move) {
    if (move.boardRevision !== board.revision) return conflict();
    const dest = column(board, move.columnId);
    const completed = dest.role === 'done';
    if (task.completed !== completed) {
      if (!move.confirm) return conflict();
      task.completed = completed;
      task.revision = board.version;
    }
    const ids = dest.taskIds.filter((id) => id !== task.id);
    const index = move.beforeId ? ids.indexOf(move.beforeId) : ids.length;
    if (index < 0) return conflict();
    place(board, task.id, dest, index);
  }
  if (change.kind === 'edit') task.revision = board.version;
  checkCompletion(task);
  return board;
}
export function bind(board: RepoTasks, p: ParsedParams<'session.bindTask'>) {
  const task = target(board, p.revision, p.taskId);
  if ((board.bindings[p.sessionId] ?? null) !== p.previousId) return conflict();
  if (!task.criteria.length) fail('bad_request', 'Add a criterion before linking a chat.');
  if (p.start) {
    if (task.completed || p.boardRevision !== board.revision) return conflict();
    const progress = board.columns.find((c) => c.role === 'progress');
    if (progress && !progress.taskIds.includes(task.id)) place(board, task.id, progress);
  }
  const old = p.previousId && board.tasks[p.previousId];
  if (old && old !== task) old.revision = ++board.version;
  link(board, task, [p.sessionId]);
  return board;
}
export function link(board: RepoTasks, task: BoardTask, parents: string[]) {
  for (const id of parents) board.bindings[id] = task.id;
  task.sessionIds = [...new Set([...task.sessionIds, ...parents])];
  task.revision = ++board.version;
}
export function saveChatTask(board: RepoTasks, edit: SessionTask | { revision: number }, parent: string) {
  const old = linkedTask(board, parent);
  if (!('title' in edit)) return archiveTask(board, edit.revision - 1, old?.id);
  const id = old?.id ?? randomUUID();
  const task = { ...edit, id };
  board.tasks[id] = task;
  if (!old && Object.keys(board.tasks).length === 1) board.sharedId = id;
  else if (!old) delete board.sharedId;
  link(board, task, [parent]);
  if (!old || task.completed !== old.completed) {
    const dest = task.completed
      ? column(board, 'done')
      : (board.columns.find((c) => c.role === 'progress') ?? column(board, 'backlog'));
    place(board, id, dest);
  }
  return board;
}
export function archiveTask(board: RepoTasks, revision: number, id?: string) {
  const task = target(board, revision, id);
  const current = board.columns.find((c) => c.taskIds.includes(task.id)) ?? conflict();
  const parents = Object.keys(board.bindings).filter((s) => board.bindings[s] === task.id);
  board.positions[task.id] = { columnId: current.id, index: current.taskIds.indexOf(task.id), parents };
  for (const s of parents) delete board.bindings[s];
  delete board.tasks[task.id];
  board.archived.unshift(task);
  place(board, task.id);
  board.version++;
  return board;
}
export function restoreTask(board: RepoTasks, revision: number, id?: string) {
  const task = board.archived.find((t) => t.revision === revision && (!id || t.id === id));
  if (!task) return fail('conflict', 'The task archive changed.');
  if (!id && Object.keys(board.tasks).length) return conflict();
  const pos = board.positions[task.id];
  const dest =
    board.columns.find((c) => c.id === pos?.columnId) ?? column(board, task.completed ? 'done' : 'backlog');
  board.archived = board.archived.filter((t) => t !== task);
  task.revision = ++board.version;
  board.tasks[task.id] = task;
  if (Object.keys(board.tasks).length > 1) delete board.sharedId;
  else if (!id) board.sharedId = task.id;
  for (const s of pos?.parents ?? []) board.bindings[s] ??= task.id;
  delete board.positions[task.id];
  place(board, task.id, dest, pos?.index);
  return board;
}
export function withoutArchivedTasks(
  records: Map<string, RepoTasks>,
  tasks: ParsedParams<'session.deleteArchivedTasks'>['tasks'],
) {
  const next = new Map(records);
  for (const { repoId, revision, taskId } of tasks) {
    const board = next.get(repoId);
    const task = board?.archived.find((t) => t.revision === revision && (!taskId || taskId === t.id));
    if (!board || !task)
      return fail('conflict', 'The task archive changed. Review your selection and try again.');
    const positions = { ...board.positions };
    delete positions[task.id];
    next.set(repoId, {
      ...board,
      version: board.version + 1,
      positions,
      archived: board.archived.filter((t) => t !== task),
      ...(board.sharedId === task.id ? { sharedId: undefined } : {}),
    });
  }
  return next;
}
export function filterTaskLinks(board: RepoTasks, keep: (id: string) => boolean) {
  let changed = false;
  const previous = board.version;
  for (const task of [...Object.values(board.tasks), ...board.archived]) {
    const ids = task.sessionIds.filter(keep);
    if (ids.length === task.sessionIds.length) continue;
    changed = true;
    task.sessionIds = ids;
    if (board.tasks[task.id]) task.revision = ++board.version;
    const pos = board.positions[task.id];
    if (pos) pos.parents = pos.parents.filter(keep);
  }
  for (const s of Object.keys(board.bindings)) if (!keep(s)) delete board.bindings[s];
  if (changed && board.version === previous) board.version++;
  return changed ? board : undefined;
}
