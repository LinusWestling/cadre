import type { RepoTaskSnapshot, SessionTask } from '@aieditor/shared';
import { ApiError } from '../../api/client.ts';
import type { LiveApi } from '../../api/live.ts';
import type { TaskChange, TaskFields } from './task.ts';

/** `at`: which control made it ("item:2", "title" …). `wait`: shown only once it is saved. */
interface Op {
  at: string;
  change: TaskChange;
  wait: boolean;
  done: (saved: boolean) => void;
}

interface Entry {
  ops: Op[];
  /** Set while a save is under way: changes are shown on the version they were made on. */
  base?: SessionTask;
  /** The daemon's last answer, until the live list has caught up with it. */
  saved?: SessionTask;
  failed: Map<string, Omit<Op, 'done'>[]>;
}

const NONE: Entry = { ops: [], failed: new Map() };
const newest = (a: SessionTask, b?: SessionTask) => (b && b.revision > a.revision ? b : a);
const fieldsOf = ({ title, criteria, completed }: SessionTask): TaskFields => ({
  title,
  criteria,
  completed,
});
const apply = (task: SessionTask, ops: readonly Op[]): SessionTask => ({
  ...task,
  ...ops.reduce<TaskFields>((t, op) => op.change(t), fieldsOf(task)),
});

/**
 * The user's edits to tasks, shown at once and saved in order, one request per task at a time. It outlives the
 * view: leaving a task never drops an edit. A save that fails takes its own edits back and can be tried again.
 */
export class TaskEdits {
  readonly #api: LiveApi;
  readonly #live: { read: () => RepoTaskSnapshot | undefined; reload: () => Promise<unknown> };
  readonly #entries = new Map<string, Entry>();
  readonly #listeners = new Set<() => void>();
  #version = 0;

  constructor(
    api: LiveApi,
    live: { read: () => RepoTaskSnapshot | undefined; reload: () => Promise<unknown> },
  ) {
    this.#api = api;
    this.#live = live;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
  version = () => this.#version;

  #changed() {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }

  #of(id: string) {
    return this.#entries.get(id) ?? NONE;
  }

  /** The task as the user has it, with edits that are still being saved. */
  view(task: SessionTask): SessionTask {
    const { base, saved, ops } = this.#of(task.id ?? '');
    return apply(
      base ?? newest(task, saved),
      ops.filter((op) => !op.wait),
    );
  }

  waiting = (id: string, at: string) => this.#of(id).ops.some((op) => op.at === at && op.wait);
  failed = (id: string, at: string) => this.#of(id).failed.has(at);

  /** Resolves true once saved. */
  edit(repoId: string, task: SessionTask, at: string, change: TaskChange, wait = false): Promise<boolean> {
    const id = task.id ?? '';
    const entry: Entry = this.#entries.get(id) ?? { ops: [], failed: new Map() };
    this.#entries.set(id, entry);
    entry.failed.delete(at);
    const result = new Promise<boolean>((done) => entry.ops.push({ at, change, wait, done }));
    // `task` can be old: an undo keeps the one it was offered on.
    if (!entry.base)
      void this.#save(repoId, id, newest(newest(task, entry.saved), this.#current(repoId, id)), entry);
    this.#changed();
    return result;
  }

  async retry(repoId: string, task: SessionTask, at: string): Promise<boolean> {
    const ops = this.#of(task.id ?? '').failed.get(at) ?? [];
    const saved = await Promise.all(ops.map((op) => this.edit(repoId, task, at, op.change, op.wait)));
    return saved.every(Boolean);
  }

  #current(repoId: string, id: string) {
    return this.#live.read()?.active.find((e) => e.repoId === repoId && e.task.id === id)?.task;
  }

  async #save(repoId: string, id: string, from: SessionTask, entry: Entry): Promise<void> {
    let base = from;
    while (entry.ops.length) {
      entry.base = base;
      const ops = [...entry.ops];
      const send = (task: SessionTask) =>
        this.#api.call('session.saveTask', {
          repoId,
          taskId: id,
          revision: task.revision,
          ...fieldsOf(apply(task, ops)),
        });
      let saved: SessionTask | undefined;
      try {
        saved = await send(base).catch(async (error: unknown) => {
          // Changed on another device: make the same edits on that version, once.
          if (!(error instanceof ApiError) || error.code !== 'conflict') throw error;
          await this.#live.reload();
          const current = this.#current(repoId, id);
          if (!current) throw error;
          base = current;
          return send(current);
        });
      } catch {
        for (const { at, change, wait } of ops)
          entry.failed.set(at, [...(entry.failed.get(at) ?? []), { at, change, wait }]);
      }
      if (saved) base = entry.saved = saved;
      entry.ops.splice(0, ops.length);
      entry.base = entry.ops.length ? base : undefined;
      for (const op of ops) op.done(!!saved);
      this.#changed();
    }
    if (
      !entry.failed.size &&
      !entry.ops.length &&
      this.#current(repoId, id)?.revision === entry.saved?.revision
    )
      this.#entries.delete(id);
  }

  /** The version to archive: every edit made so far is saved or taken back. */
  async settled(repoId: string, task: SessionTask): Promise<SessionTask> {
    const id = task.id ?? '';
    while (this.#of(id).ops.length) await new Promise<void>((next) => this.#once(next));
    return newest(this.#current(repoId, id) ?? task, this.#of(id).saved);
  }

  #once(run: () => void) {
    const stop = this.subscribe(() => {
      stop();
      run();
    });
  }
}
