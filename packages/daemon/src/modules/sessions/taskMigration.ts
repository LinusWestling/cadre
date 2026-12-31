import { createHash } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { METHODS, type SessionSummary, type SessionTask } from '@aieditor/shared';
import { z } from 'zod';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import { taskParent, taskRepo } from './repoTasks.ts';
import { filterTaskLinks as filterLinks, noTasks, type RepoTasks } from './taskRecords.ts';

/** Chat files written before repositories had a task file carry the task themselves. */
export type LegacySummary = SessionSummary & { task?: SessionTask; taskRevision?: number };

/** Archive and deletion both leave a version so an old editor cannot overwrite the next task. */
type TaskRecord = SessionTask | { revision: number };
interface LegacyTasks {
  current: TaskRecord;
  archived: SessionTask[];
}

const revision = z.number().int().positive();
const { title, criteria, completed } = METHODS['session.saveTask'].params.shape;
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
function migrateTasks(records: Map<string, LegacyTasks>, sessions: LegacySummary[]): boolean {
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
  sourceUrl: z
    .string()
    .url()
    .regex(/^https?:\/\//i)
    .optional(),
});
/** Every link points at a saved task, and no id or revision is used twice. */
function consistent(r: RepoTasks): boolean {
  const all = [...Object.values(r.tasks), ...r.archived];
  const gone = new Set(r.archived.map((t) => t.id));
  return (
    Object.entries(r.tasks).every(([id, t]) => t.id === id) &&
    new Set(all.map((t) => t.id)).size === all.length &&
    new Set(all.map((t) => t.revision)).size === all.length &&
    all.every((t) => t.revision <= r.version) &&
    (!r.sharedId || ((!!r.tasks[r.sharedId] || gone.has(r.sharedId)) && Object.keys(r.tasks).length <= 1)) &&
    Object.entries(r.links).every(([s, id]) => r.tasks[id]?.sessionIds.includes(s)) &&
    Object.keys(r.unlinked).length === gone.size &&
    r.archived.every((t) => r.unlinked[t.id]?.every((s) => t.sessionIds.includes(s)))
  );
}
const record = z
  .strictObject({
    version: count,
    tasks: z.record(key, card),
    archived: z.array(card),
    links: z.record(key, key),
    unlinked: z.record(key, z.array(key)),
    sharedId: key.optional(),
  })
  .refine(consistent);
const fileSchema = z.strictObject({ format: z.literal(3), repos: z.record(key, record) });

export function taskData(records: Map<string, RepoTasks>) {
  const data = { format: 3, repos: Object.fromEntries(records) };
  fileSchema.parse(data);
  return data;
}

/** Tasks saved while repositories had a board. Its columns, order and personal cards are dropped. */
const PERSONAL = '~personal';
const boardCard = card.extend({ sourceTodoId: key.optional() }).transform(({ sourceTodoId: _, ...t }) => t);
const boardFile = z.strictObject({
  format: z.literal(2),
  boards: z.record(
    key,
    z
      .object({
        version: count,
        sharedId: key.optional(),
        tasks: z.record(key, boardCard),
        archived: z.array(boardCard),
        bindings: z.record(key, key),
        positions: z.record(key, z.object({ parents: z.array(key) })),
      })
      .transform(({ version, sharedId, tasks, archived, bindings, positions }): RepoTasks => {
        const unlinked = Object.fromEntries(Object.entries(positions).map(([id, p]) => [id, p.parents]));
        return {
          version,
          tasks,
          archived,
          links: bindings,
          unlinked,
          ...(sharedId ? { sharedId } : {}),
        };
      })
      .refine(consistent),
  ),
});

function convert(repoId: string, { current, archived }: LegacyTasks): RepoTasks {
  const saved = { ...noTasks(), version: current.revision };
  function identify(t: SessionTask) {
    const id = createHash('sha256')
      .update(JSON.stringify([repoId, t.revision]))
      .digest('hex');
    return { ...t, id };
  }
  if ('title' in current) {
    const t = identify(current);
    saved.tasks[t.id] = t;
    for (const s of t.sessionIds) saved.links[s] = t.id;
    saved.archived = archived.map(identify);
    for (const a of saved.archived) saved.unlinked[a.id] = a.sessionIds;
    return { ...saved, sharedId: t.id };
  }
  saved.archived = archived.map(identify);
  for (const a of saved.archived) saved.unlinked[a.id] = a.sessionIds;
  return saved;
}

/** Never treat a missing store as a new installation. The copy kept by a migration also marks that there was one. */
export async function loadTasks(file: string, sessions: LegacySummary[]) {
  const raw = await readJson<unknown>(file, undefined);
  const format = raw && typeof raw === 'object' && 'format' in raw ? raw.format : 1;
  if (raw === undefined)
    for (const copy of [file + '.v2', file + '.v1'])
      if ((await readJson(copy, undefined)) !== undefined)
        throw new Error('Missing task store. Restore ' + copy);
  let records: Map<string, RepoTasks>;
  let snapshot: unknown = raw;
  let changed = format !== 3;
  if (format !== 1) {
    records = new Map(
      Object.entries(format === 2 ? boardFile.parse(raw).boards : fileSchema.parse(raw).repos),
    );
    records.delete(PERSONAL);
    const parents = new Map(sessions.filter(taskParent).map((s) => [s.id, taskRepo(s)]));
    for (const [repo, r] of records) if (filterLinks(r, (id) => parents.get(id) === repo)) changed = true;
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
    const backup = format === 3 ? undefined : file + '.v' + format;
    if (backup && (await readJson(backup, undefined)) === undefined) await writeJson(backup, snapshot);
    try {
      await writeJson(file, data);
      const saved = fileSchema.parse(await readJson(file, null));
      if (!isDeepStrictEqual(saved, JSON.parse(JSON.stringify(data))))
        throw new Error('Task store readback failed');
    } catch (error) {
      if (raw !== undefined) await writeJson(file, raw);
      else {
        await unlink(file).catch(() => {});
        if (backup) await unlink(backup).catch(() => {});
      }
      throw error;
    }
  }
  return records;
}
