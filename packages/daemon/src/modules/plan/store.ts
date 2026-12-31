import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  type IssueFeed,
  issueFeed,
  noteSummary,
  type ParsedParams,
  type PlanAccess,
  type PlanIssue,
  type PlanLevel,
  type PlanNote,
  type PlanSection,
  type PlanTodo,
  type PlanVersion,
  planAccess,
  planNote,
  planTodo,
  TASK_LIMITS,
  unseenImports,
} from '@aieditor/shared';
import { z } from 'zod';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { EventBus } from '../../core/events.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';

const defaults: PlanAccess = { revision: 0, boards: {}, notes: 'none', todos: 'none' };
const noteFile = z.object({ version: z.literal(1), rows: planNote.array() });
const todoFile = z.object({
  version: z.literal(1),
  rows: planTodo.array(),
  feeds: issueFeed.array().default([]),
  dismissed: z.record(z.string(), z.number()).default({}),
});
const policyFile = z.object({ version: z.literal(1), access: planAccess });
function conflict(): never {
  return fail('conflict', 'This item changed. Review the latest version and try again.');
}
function checked<T extends PlanNote>(rows: T[], p: PlanVersion): T {
  const item = rows.find((x) => x.id === p.id);
  if (!item || item.revision !== p.revision) return conflict();
  return item;
}

export function feedSince(feed: IssueFeed) {
  return Math.max(feed.enabledAt, (feed.lastSync ?? 0) - 5 * 60_000);
}
export class PlanStore {
  readonly #path: string;
  readonly #bus: EventBus;
  #data: { notes: PlanNote[]; todos: PlanTodo[]; access: PlanAccess } = {
    notes: [],
    todos: [],
    access: defaults,
  };
  #feeds: IssueFeed[] = [];
  #dismissed: Record<string, number> = {};
  #tail = Promise.resolve();
  constructor(dir: string, bus: EventBus) {
    this.#path = path.join(dir, 'plan');
    this.#bus = bus;
  }
  #file(section: PlanSection | 'access') {
    return path.join(this.#path, section + '.json');
  }
  async load() {
    const [notes, todos, policy] = await Promise.all([
      readJson(this.#file('notes'), { version: 1, rows: [] }),
      readJson(this.#file('todos'), { version: 1, rows: [] }),
      readJson(this.#file('access'), { version: 1, access: defaults }),
    ]);
    const saved = todoFile.parse(todos);
    this.#feeds = saved.feeds;
    this.#dismissed = saved.dismissed;
    this.#data = {
      notes: noteFile.parse(notes).rows,
      todos: saved.rows,
      access: policyFile.parse(policy).access,
    };
  }
  drain() {
    return this.#tail;
  }
  #run<T>(fn: () => Promise<T>) {
    const next = this.#tail.then(fn);
    this.#tail = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  get access() {
    return this.#data.access;
  }
  level(section: PlanSection | 'board', repoId?: string): PlanLevel {
    if (section !== 'board') return this.access[section];
    return repoId && Object.hasOwn(this.access.boards, repoId)
      ? (this.access.boards[repoId] ?? 'none')
      : 'none';
  }
  require(section: PlanSection | 'board', admin: boolean, repoId?: string) {
    const level = this.level(section, repoId);
    if (level === 'none' || (admin && level !== 'admin'))
      fail('forbidden', 'Agent access denied. Check Plan → Agent access.');
  }
  setAccess({ revision, board, repoId, todos, notes }: ParsedParams<'plan.setAccess'>) {
    return this.#run(async () => {
      if (this.access.revision !== revision) return conflict();
      const boards = repoId ? { ...this.access.boards, [repoId]: board } : this.access.boards;
      const access = { revision: revision + 1, boards, todos, notes };
      const next = { ...this.#data, access };
      await writeJson(this.#file('access'), { version: 1, access });
      this.#data = next;
      this.#bus.emit('plan.access', access);
      return access;
    });
  }
  todos() {
    return this.#data.todos;
  }
  notes(query = '') {
    const q = query.toLowerCase();
    return this.#data.notes.filter((n) => !q || n.text.toLowerCase().includes(q)).map(noteSummary);
  }
  readNote(id: string) {
    return this.#data.notes.find((x) => x.id === id) ?? fail('not_found', 'Note no longer available.');
  }
  agentList(section: PlanSection, query = '', archived = false) {
    this.require(section, archived);
    return this.#data[section]
      .filter(
        (x) =>
          !!x.archivedAt === archived &&
          !(x as PlanTodo).taskId &&
          x.text.toLowerCase().includes(query.toLowerCase()),
      )
      .map((x) => (section === 'notes' ? noteSummary(x) : x));
  }
  async #write(section: PlanSection, upsert: PlanTodo[], removed: string[] = [], feeds = this.#feeds) {
    const ids = new Set([...removed, ...upsert.map((x) => x.id)]);
    const rows = [...this.#data[section].filter((x) => !ids.has(x.id)), ...upsert];
    const next = { ...this.#data, [section]: rows };
    if (section === 'todos') {
      // Deletions within an overlapping read window must survive retries, including a manual import race.
      const dismissed = { ...this.#dismissed };
      if (removed.length && feeds.length) {
        for (const row of this.todos())
          if (row.source && ids.has(row.id)) dismissed[row.source.key] = Date.now();
      }
      for (const [key, at] of Object.entries(dismissed))
        if (!feeds.some((f) => feedSince(f) <= at)) delete dismissed[key];
      await writeJson(this.#file(section), { version: 1, rows, feeds, dismissed }, 'compact');
      this.#feeds = feeds;
      this.#dismissed = dismissed;
    } else await writeJson(this.#file(section), { version: 1, rows }, 'compact');
    this.#data = next;
    if (section === 'notes') this.#bus.emit('plan.notes', { upsert: upsert.map(noteSummary), removed });
    else if (upsert.length || removed.length) this.#bus.emit('plan.todos', { upsert, removed });
  }
  save(section: PlanSection, p: ParsedParams<'plan.saveNote'>, agent = false) {
    return this.#run(async () => {
      if (agent) this.require(section, true);
      const item: PlanTodo | undefined = this.#data[section].find((x) => x.id === p.id);
      if (item?.archivedAt || item?.target || (item?.revision ?? 0) !== p.revision) return conflict();
      const now = Date.now();
      const tags = [...new Map(p.tags.map((t) => [t.toLowerCase(), t])).values()];
      // An omitted link preserves the stored one; null unlinks, and a new item starts unlinked.
      const repoId = p.repoId === undefined ? (item?.repoId ?? null) : p.repoId;
      // Typing that was undone, or a repeated save: nothing to write, and nothing to send to other devices.
      if (
        item &&
        item.text === p.text &&
        (item.repoId ?? null) === repoId &&
        JSON.stringify(item.tags) === JSON.stringify(tags)
      )
        return item;
      const row = {
        ...item,
        ...p,
        repoId,
        tags,
        createdAt: item?.createdAt ?? now,
        updatedAt: now,
        archivedAt: null,
        revision: p.revision + 1,
      };
      await this.#write(section, [row]);
      return row;
    });
  }
  archive(section: PlanSection, p: ParsedParams<'plan.archiveNote'>, agent = false) {
    return this.#run(async () => {
      if (agent) this.require(section, true);
      const item: PlanTodo = checked(this.#data[section], p);
      if (item.target || !!item.archivedAt === p.archived) return conflict();
      const row = { ...item, revision: p.revision + 1, archivedAt: p.archived ? Date.now() : null };
      await this.#write(section, [row]);
      return row;
    });
  }
  purge(section: PlanSection, items: PlanVersion[]) {
    return this.#run(async () => {
      for (const p of items) if (!checked(this.#data[section], p).archivedAt) return conflict();
      await this.#write(
        section,
        [],
        items.map((p) => p.id),
      );
      return null;
    });
  }
  get feeds() {
    return this.#feeds;
  }
  configure(repo: string, enable: boolean) {
    return this.#run(async () => {
      if (this.feeds.some((f) => f.repo === repo) === enable) return;
      if (enable && this.feeds.length >= 10)
        fail('bad_request', 'Automatic import supports up to 10 repositories.');
      const feeds = this.feeds.filter((f) => f.repo !== repo);
      if (enable) feeds.push({ repo, enabledAt: Date.now(), lastSync: null, added: 0 });
      await this.#write('todos', [], [], feeds);
    });
  }
  importIssues(
    { issues, repoId }: { issues: PlanIssue[]; repoId?: string | null },
    sync?: { feed: IssueFeed; started: number; signal: AbortSignal },
  ) {
    return this.#run(async () => {
      if (sync) {
        sync.signal.throwIfAborted();
        if (!this.feeds.includes(sync.feed) || issues.some((i) => i.repo !== sync.feed.repo))
          return conflict();
      }
      const known = this.todos().map((x) => x.source?.key);
      if (sync) known.push(...Object.keys(this.#dismissed));
      const added: PlanTodo[] = [];
      for (const { title, ...source } of unseenImports(issues, known)) {
        const now = Date.now();
        added.push({
          id: randomUUID(),
          text: title,
          revision: 1,
          tags: ['github'],
          ...(repoId ? { repoId } : {}),
          source,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
        });
      }
      if (sync) {
        const feeds = this.feeds.map((f) =>
          f === sync.feed ? { ...f, lastSync: sync.started, added: added.length } : f,
        );
        await this.#write('todos', added, [], feeds);
      } else if (added.length) await this.#write('todos', added);
      return { added: added.length, skipped: issues.length - added.length };
    });
  }
  // Record intent first. After a crash, retry only at the original destination with the same operation ID.
  promote(
    p: ParsedParams<'plan.promote'>,
    sessions: DaemonContext['sessions'],
    agent = false,
    checkout = p.repoId,
  ) {
    const guard = () => {
      if (agent) {
        this.require('todos', true);
        this.require('board', true, p.repoId);
      }
    };
    return this.#run(async () => {
      guard();
      const item = this.todos().find((x) => x.id === p.id);
      if (!item || item.archivedAt || (item.target && item.target !== p.repoId)) return conflict();
      if (item.text.length > TASK_LIMITS.title)
        return fail('bad_request', 'Shorten the title before promotion.');
      if (item.taskId) return { taskId: item.taskId };
      if (!item.target && item.revision !== p.revision) return conflict();
      const pending = item.target
        ? item
        : { ...item, target: p.repoId, checkout, revision: item.revision + 1 };
      if (!item.target) await this.#write('todos', [pending]);
      const result = await sessions.createBoardTask(
        {
          repoId: p.repoId,
          title: item.text,
          sourceTodoId: item.id,
          sourceUrl: item.source?.url,
          operationId: item.id,
        },
        guard,
      );
      await this.#write('todos', [{ ...pending, revision: pending.revision + 1, taskId: result.taskId }]);
      return result;
    });
  }
}
