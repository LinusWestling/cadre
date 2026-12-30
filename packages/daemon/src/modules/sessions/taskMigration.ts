import { createHash } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { METHODS, type SessionSummary, type SessionTask } from '@aieditor/shared';
import { z } from 'zod';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import { taskParent, taskRepo } from './repoTasks.ts';
import { blankBoard, filterTaskLinks as filterBoardLinks, type RepoTasks } from './taskBoard.ts';

/** Archive and deletion both leave a version so an old editor cannot overwrite the next task. */
type TaskRecord = SessionTask | { revision: number };
interface LegacyTasks {
  current: TaskRecord;
  archived: SessionTask[];
}

const revision = z.number().int().positive();
const { title, criteria, completed } = METHODS['session.setTask'].params.shape;
const task = z.strictObject({
  revision,
  title,
  criteria,
  completed,
  sessionIds: z.array(z.string()),
  mergedTitles: z.array(z.string()).optional(),
});
const current = z.union([z.strictObject({ revision }), task]);
// A partial record is neither a deletion nor an empty task. Reject the entire snapshot.
// Archived revisions are immutable keys, newest first and strictly behind the current version.
const legacyFile = z.record(
  z.string().min(1),
  z.union([
    current.transform((current): LegacyTasks => ({ current, archived: [] })),
    z
      .strictObject({ current, archived: z.array(task) })
      .refine(({ current, archived }) =>
        archived.every((t, i) => t.revision < (archived[i - 1] ?? current).revision),
      ),
  ]),
);

/** Dropping a chat link never removes a task or changes an archived task's key. */
function filterTaskLinks(
  { current, archived }: LegacyTasks,
  keep: (id: string) => boolean,
): LegacyTasks | undefined {
  function filter(task: SessionTask) {
    const sessionIds = task.sessionIds.filter(keep);
    return sessionIds.length === task.sessionIds.length ? task : { ...task, sessionIds };
  }
  const active = 'title' in current ? filter(current) : current;
  const saved = archived.map(filter);
  if (active === current && saved.every((t, i) => t === archived[i])) return;
  return {
    current: active === current ? current : { ...active, revision: current.revision + 1 },
    archived: saved,
  };
}

/** Import the former per-chat records only once. A saved task or deletion wins over stale session files. */
function migrateTasks(records: Map<string, LegacyTasks>, sessions: SessionSummary[]): boolean {
  const legacy = new Map<string, SessionTask[]>();
  const parents = new Map<string, string>();
  // The newest unfinished task supplies the name and current chat. Keep all distinct evidence.
  sessions.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id));
  for (const s of sessions) {
    if (!taskParent(s)) continue;
    const repo = taskRepo(s);
    parents.set(s.id, repo);
    if (!s.task || records.has(repo)) continue;
    const tasks = legacy.get(repo) ?? [];
    tasks.push(s.task);
    legacy.set(repo, tasks);
  }
  for (const [repo, tasks] of legacy) {
    const current = tasks.findLast((task) => !task.completed) ?? tasks.at(-1);
    if (!current) continue;
    const titles = new Set<string>();
    const criteria: SessionTask['criteria'] = [];
    const seen = new Set<string>();
    const ids = new Set<string>();
    let revision = 0;
    for (const task of [...tasks.filter((t) => t !== current), current]) {
      revision = Math.max(revision, task.revision);
      if (task.title !== current.title) titles.add(task.title);
      for (const criterion of task.criteria) {
        const key = JSON.stringify([criterion.text, criterion.met, criterion.evidence]);
        if (!seen.has(key)) criteria.push(criterion);
        seen.add(key);
      }
      for (const id of task.sessionIds) if (parents.get(id) === repo) ids.add(id);
    }
    records.set(repo, {
      archived: [],
      current: {
        ...current,
        ...(titles.size ? { mergedTitles: [...titles] } : {}),
        completed: tasks.every((t) => t.completed) && (tasks.length === 1 || criteria.every((c) => c.met)),
        criteria: tasks.length === 1 ? current.criteria : criteria,
        sessionIds: [...ids],
        revision: tasks.length === 1 ? revision : revision + 1,
      },
    });
  }
  // A crash between saving the task and removing/creating a chat can leave a stale link.
  let changed = legacy.size > 0;
  for (const [repo, record] of records) {
    const updated = filterTaskLinks(record, (id) => parents.get(id) === repo);
    if (updated) {
      records.set(repo, updated);
      changed = true;
    }
  }
  return changed;
}

const key = z.string().min(1);
const count = z.number().int().nonnegative();
const card = task.extend({
  id: key,
  criteria: z.array(criteria.element),
  description: z.string().optional(),
  sourceTodoId: key.optional(),
  sourceUrl: z
    .string()
    .url()
    .regex(/^https?:\/\//i)
    .optional(),
});
const boardSchema = z
  .strictObject({
    repoId: key,
    version: count,
    revision: count,
    sharedId: key.optional(),
    tasks: z.record(key, card),
    archived: z.array(card),
    columns: z.array(
      z.strictObject({
        id: key,
        name: key,
        role: z.enum(['backlog', 'progress', 'review', 'done', 'custom']),
        taskIds: z.array(key),
      }),
    ),
    bindings: z.record(key, key),
    receipts: z.record(key, key),
    positions: z.record(key, z.strictObject({ columnId: key, index: count, parents: z.array(key) })),
  })
  .refine((b) => {
    const ids = new Set<string>(),
      columns = new Set<string>(),
      versions = new Set<number>();
    for (const c of b.columns) {
      if (columns.has(c.id) || (c.role !== 'custom' && c.role !== c.id)) return false;
      columns.add(c.id);
      for (const id of c.taskIds) {
        const t = b.tasks[id];
        if (ids.has(id) || !t || t.id !== id || t.completed !== (c.role === 'done')) return false;
        ids.add(id);
      }
    }
    if (
      !['backlog', 'done'].every((role) => b.columns.some((c) => c.role === role)) ||
      ids.size !== Object.keys(b.tasks).length
    )
      return false;
    for (const t of b.archived) {
      if (
        ids.has(t.id) ||
        !b.positions[t.id] ||
        b.positions[t.id]?.parents.some((s) => !t.sessionIds.includes(s))
      )
        return false;
      ids.add(t.id);
    }
    for (const t of [...Object.values(b.tasks), ...b.archived]) {
      if (versions.has(t.revision) || t.revision > b.version) return false;
      versions.add(t.revision);
    }
    return (
      b.revision <= b.version &&
      Object.keys(b.positions).length === b.archived.length &&
      (!b.sharedId || (ids.has(b.sharedId) && Object.keys(b.tasks).length <= 1)) &&
      Object.entries(b.bindings).every(([s, id]) => b.tasks[id]?.sessionIds.includes(s))
    );
  });
const fileSchema = z
  .strictObject({ format: z.literal(2), boards: z.record(key, boardSchema) })
  .refine(({ boards }) => Object.entries(boards).every(([id, b]) => b.repoId === id));
export function taskData(records: Map<string, RepoTasks>) {
  const data = { format: 2, boards: Object.fromEntries(records) };
  fileSchema.parse(data);
  return data;
}
function convert(repoId: string, { current, archived }: LegacyTasks) {
  const board = blankBoard(repoId);
  board.version = current.revision;
  function identify(t: SessionTask) {
    const id = createHash('sha256')
      .update(JSON.stringify([repoId, t.revision]))
      .digest('hex');
    return { ...t, id };
  }
  if ('title' in current) {
    const t = identify(current);
    board.tasks[t.id] = t;
    board.sharedId = t.id;
    for (const s of t.sessionIds) board.bindings[s] = t.id;
    board.columns.find((c) => c.role === (t.completed ? 'done' : 'progress'))?.taskIds.push(t.id);
  }
  board.archived = archived.map((t) => {
    const saved = identify(t);
    board.positions[saved.id] = {
      columnId: t.completed ? 'done' : 'progress',
      index: 0,
      parents: t.sessionIds,
    };
    return saved;
  });
  return board;
}

/** Never treat a missing v2 store as a new installation. A retained v1 copy is also a migration marker. */
export async function loadBoards(file: string, sessions: SessionSummary[]) {
  const raw = await readJson<unknown>(file, undefined);
  const backup = file + '.v1';
  if (raw === undefined && (await readJson(backup, undefined)) !== undefined)
    throw new Error('Missing task store. Restore ' + backup);
  let records: Map<string, RepoTasks>;
  let snapshot: unknown = raw;
  let changed = false;
  if (raw && typeof raw === 'object' && 'format' in raw) {
    records = new Map(Object.entries(fileSchema.parse(raw).boards));
    const parents = new Map(sessions.filter(taskParent).map((s) => [s.id, taskRepo(s)]));
    for (const [repo, b] of records)
      if (filterBoardLinks(b, (id) => parents.get(id) === repo)) changed = true;
  } else {
    const legacy = new Map(Object.entries(legacyFile.parse(raw === undefined ? {} : raw)));
    for (const s of sessions) if (s.task && taskParent(s) && !legacy.has(taskRepo(s))) task.parse(s.task);
    changed = migrateTasks(legacy, sessions) || raw !== undefined;
    // Include tasks imported from chat files while preserving every original repository record.
    snapshot = { ...Object.fromEntries(legacy), ...(raw ?? {}) };
    records = new Map([...legacy].map(([repo, tasks]) => [repo, convert(repo, tasks)]));
  }
  if (changed) {
    const data = taskData(records);
    if (raw === undefined || !(raw && typeof raw === 'object' && 'format' in raw)) {
      if ((await readJson(backup, undefined)) === undefined) await writeJson(backup, snapshot);
    }
    try {
      await writeJson(file, data);
      const saved = fileSchema.parse(await readJson(file, null));
      if (!isDeepStrictEqual(saved, JSON.parse(JSON.stringify(data))))
        throw new Error('Task store readback failed');
    } catch (error) {
      if (raw !== undefined) await writeJson(file, raw);
      else {
        await unlink(file).catch(() => {});
        await unlink(backup).catch(() => {});
      }
      throw error;
    }
  }
  return records;
}
