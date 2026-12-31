import { mkdir, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import {
  type ChatImage,
  type ChatItem,
  hasTasks,
  type ParsedParams,
  type SessionSummary,
} from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import type { Logger } from '../../core/log.ts';
import type {
  PromptImage as BackendPromptImage,
  BackendSession,
  PromptAuthority,
} from '../agents/backend.ts';
import { type RepoRegistry, repoIdFor } from '../repos/index.ts';
import { afterDiscard } from './guidance.ts';
import { loadImages } from './images.ts';
import type { PromptSource } from './registry.ts';
import { mainTaskRepo, taskRepo, withTask } from './repoTasks.ts';
import {
  blankBoard,
  linkedTask,
  type RepoTasks,
  type TaskChange,
  taskSnapshot,
  withoutArchivedTasks,
} from './taskBoard.ts';
import { loadBoards, taskData } from './taskMigration.ts';
import { findItem, newTimeline, putItem, systemItem, type Timeline } from './timeline.ts';

const SAVE_DELAY = 400;

/** A prompt that waits for the CLI: sent while it was starting or signed out, or failed (sign-in / limit / rate limit). */
export interface PendingPrompt {
  /** Bound to a Connect phone's current access. A restart cannot rebuild it, so the prompt is not restored. */
  canDeliver?: PromptAuthority;
  background?: boolean;
  text: string;
  source: PromptSource;
  /** Disk references survive a restart, even if the transcript card has scrolled out. */
  images?: ChatImage[];
  /** Files for the running backend. Never written into the session JSON. */
  files?: BackendPromptImage[];
  /** Dispatch order of in-flight sends, used when failures settle out of order. */
  order?: number;
  /** Its chat card when that shows "Queued": marked sent once the resend reaches the CLI. */
  itemId?: string;
}

const recent = (at: string) => Date.now() - Date.parse(at) < 24 * 60 * 60_000;

export interface Persisted {
  summary: SessionSummary;
  items: ChatItem[];
  prunedSendIds?: string[];
  /** Prompts waiting for the CLI, oldest first; sent in order when it runs. */
  pendingPrompts?: PendingPrompt[];
  /** Direct messages refused by the CLI and reports awaiting Claude's hook, with sender attribution. */
  pendingHub?: { fromSessionId: string; body: string; kind?: 'report' }[];
  /** Older files: a single waiting prompt (read on load, never written). */
  pendingPrompt?: string;
  /** Notes for the agent, prepended to the next prompt (e.g. "your edit was reverted"). */
  notes?: string[];
  /** Hub messages are among its `notes`, kept while it waited for a login: they are sent as soon as it goes on. */
  /** A held task also qualifies the next delivery for launch guidance. */
  heldHub?: true | 'task' | undefined;
  /** The user named this session; the CLI's own title (session_info_update) does not replace it. */
  userTitle?: boolean;
  /** New human sessions only. Reserve the check for one message even when several are queued. */
  firstPrompt?: true | string;
  /** The CLI's ids of earlier conversations of this session (`/clear`, a resume that failed): deleted with it. */
  formerExternalIds?: string[];
}

/** One session in memory: what is persisted plus its runtime handles. */
export interface Entry extends Omit<Persisted, 'pendingPrompt' | 'items'>, Timeline {
  canOfferTask?: 'create' | 'extend';
  /** Keep an old chat's task on disk, hidden until the repository task file can be read again. */
  unmigratedTask?: SessionSummary['task'];
  acceptingPrompt?: Promise<void>;
  /** Serialize changes and permanently invalidate older Connect turns, even after switching back. */
  modeChange?: Promise<SessionSummary>;
  modeRevision?: number;
  /** Bumped on explicit Stop, including while a message's attachments are being saved. */
  promptStop?: number;
  hubConnected?: boolean;
  /** Launch snapshot, consumed once this CLI takes an ordinary prompt. */
  pluginGuidance?: string;
  live?: BackendSession;
  /** The ACP child id when this is a CLI sub-agent (origin 'subagent'). */
  childExternalId?: string;
  starting?: Promise<void>;
  /** That start has handed its options to the CLI: a model or effort changed now is not in them. */
  launched?: boolean;
  /** The latest model and effort chosen while such a start is under way. */
  picked?: { model?: string; effort?: string };
  hubStop?: AbortController;
  /** When a prompt or hub message was last handed to this session (the memory guard leaves it alone a while). */
  inputAt?: number;
  /** Suppress another automatic continuation on the same reset after a manual or timed resume. */
  lastParentResumeAt?: string;
  turnLimit?: NonNullable<SessionSummary['usagePause']>;
  /**
   * The CLI that itself reported a usage limit. It may sit in its limit dialog, where no message can be
   * typed, so the next message starts it again (same conversation) instead of typing into it.
   */
  limitLive?: BackendSession;
  /** That restart in progress: later messages wait for it too, so they keep their order. */
  freshening?: Promise<void>;
  recoveringCheckout?: Promise<void> | undefined;
  /** Being started again after it waited for a login: a quit now leaves it waiting, not stopped. */
  loginRetry?: boolean;
  /** Its turn was cut off by an expired login, and the CLI could not start after it: the next retry goes on with it. */
  loginUnfinished?: boolean;
  /** `retry` under way: another caller joins it, and Stop calls it off. */
  retrying?: { done: Promise<SessionSummary>; stop: AbortController } | undefined;
  startError?: string;
  closing?: boolean;
  stopTimer?: NodeJS.Timeout | undefined;
  rate?: { attempt: number; timer: NodeJS.Timeout };
}

export function wasWorking({ summary, pendingHub }: Pick<Persisted, 'summary' | 'pendingHub'>): boolean {
  return (
    ['starting', 'running', 'waiting'].includes(summary.state) ||
    (['idle', 'error'].includes(summary.state) && !!pendingHub?.some((m) => m.kind === 'report'))
  );
}

/**
 * The session entries and their files in `<dataDir>/sessions/<id>.json`: hydration, debounced saves,
 * ordered per-id writes, removal and the final flush. The only writer of those files.
 */
export class SessionStore {
  #dir: string;
  #log: Logger;
  #entries = new Map<string, Entry>();
  #saveTimers = new Map<string, NodeJS.Timeout>();
  #writes = new Map<string, Promise<boolean>>();
  #taskFile: string;
  #tasks: Map<string, RepoTasks> | undefined = new Map();
  #taskWrite: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string, log: Logger) {
    this.#dir = path.join(dataDir, 'sessions');
    this.#taskFile = path.join(dataDir, 'repo-tasks.json');
    this.#log = log;
  }

  get(id: string): Entry | undefined {
    return this.#entries.get(id);
  }

  require(sessionId: string): Entry {
    const e = this.get(sessionId);
    if (!e) return fail('not_found', 'no such session');
    return e;
  }

  all(): Entry[] {
    return [...this.#entries.values()];
  }

  add(e: Entry): void {
    const record = this.#tasks?.get(taskRepo(e.summary));
    if (record) e.summary = this.#project(e.summary, record);
    this.#entries.set(e.summary.id, e);
  }

  get tasksAvailable(): boolean {
    return this.#tasks !== undefined;
  }

  #records() {
    if (!this.#tasks)
      return fail(
        'internal',
        'Tasks are unavailable. Restore repo-tasks.json from backup (repo-tasks.json.v1 before migration) and restart.',
      );
    return this.#tasks;
  }

  listTasks() {
    return taskSnapshot(this.#records());
  }

  board(repo: string) {
    return this.#records().get(repo) ?? blankBoard(repo);
  }
  #project(s: SessionSummary, board: RepoTasks) {
    let parent = s;
    while (parent.parentId) {
      const next = this.get(parent.parentId)?.summary;
      if (!next || taskRepo(next) !== board.repoId) break;
      parent = next;
    }
    const task = linkedTask(board, parent.id);
    return withTask(s, task ?? { revision: board.version });
  }

  async deleteArchivedTasks(tasks: ParsedParams<'session.deleteArchivedTasks'>['tasks']) {
    return this.#writeTasks(async () => {
      await this.#commitTasks(withoutArchivedTasks(this.#records(), tasks));
      const updated: SessionSummary[] = [];
      for (const repo of new Set(tasks.map((t) => t.repoId)))
        updated.push(...this.#refresh(repo, this.board(repo)));
      return updated;
    });
  }

  #writeTasks<T>(run: () => Promise<T>) {
    const result = this.#taskWrite.then(run);
    this.#taskWrite = result.catch(() => undefined);
    return result;
  }

  async #commitTasks(next: Map<string, RepoTasks>) {
    await writeJson(this.#taskFile, taskData(next)).catch((err) => {
      this.#log.error('saving repository tasks failed', { error: String(err) });
      fail('internal', 'Could not save the task. Please try again.');
    });
    this.#tasks = next;
  }

  /** One file for all projects. Check the revision and derive links inside the same queue as the write. */
  saveTask(repo: string, change: TaskChange, transfer?: string): Promise<SessionSummary[] | undefined> {
    return this.#writeTasks(async () => {
      const records = this.#records();
      const previous = this.board(repo);
      const destination = transfer ? structuredClone(this.board(transfer)) : undefined;
      const record = change(structuredClone(previous), destination);
      if (!record) return;
      const next = new Map(records).set(repo, record);
      if (destination) next.set(destination.repoId, destination);
      await this.#commitTasks(next);
      return this.#refresh(repo, record).concat(
        destination ? this.#refresh(destination.repoId, destination) : [],
      );
    });
  }
  #refresh(repo: string, record: RepoTasks) {
    const updated: SessionSummary[] = [];
    for (const e of this.#entries.values()) {
      if (taskRepo(e.summary) !== repo) continue;
      const projected = this.#project(e.summary, record);
      if (e.summary.taskRevision === projected.taskRevision && e.summary.task?.id === projected.task?.id)
        continue;
      if (e.summary.task?.id !== projected.task?.id) delete e.canOfferTask;
      e.summary = projected;
      updated.push(e.summary);
    }
    return updated;
  }

  /**
   * Read every saved session without starting a CLI: live states become `stopped` and keep an
   * interruption marker for hub recovery (D56). `restore` sees each entry before it joins the store.
   */
  async load(restore: (e: Entry, wasLive: boolean) => void, repos?: RepoRegistry): Promise<void> {
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    for (const f of await readdir(this.#dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const p = await readJson<Persisted | null>(path.join(this.#dir, f), null);
        if (!p?.summary?.id) continue;
        const wasLive = wasWorking(p);
        // A queued restart does not survive the app: nothing is running to wait for any more.
        // Nor do background tasks: they ended with the CLI.
        const saved: SessionSummary =
          p.summary.pendingRelaunch || hasTasks(p.summary)
            ? { ...p.summary, pendingRelaunch: undefined, background: undefined, lingering: undefined }
            : p.summary;
        const summary: SessionSummary = wasLive
          ? {
              ...saved,
              state: 'stopped',
              statusLine: 'app closed',
              waitingAt: undefined,
              // When it last worked is not known after a crash: count from now.
              inactiveAt: new Date().toISOString(),
              interruptedAt:
                saved.statusLine === 'stopping' || saved.statusLine === 'stopped'
                  ? undefined
                  : (saved.interruptedAt ?? new Date().toISOString()),
            }
          : saved;
        // Older versions saved an expired login as an error. A recent one goes on after a login like any other;
        // work left days ago does not start by itself.
        if (summary.state === 'error' && summary.statusLine === 'signed out' && recent(summary.updatedAt))
          Object.assign(summary, {
            state: 'login-needed',
            statusLine: 'login needed',
            loginNeededAt: summary.updatedAt,
          });
        const { pendingPrompt: legacy, ...rest } = p;
        const e: Entry = { ...rest, summary, ...newTimeline(p.items) };
        if (typeof e.firstPrompt === 'string') {
          const reserved = findItem(e, e.firstPrompt);
          if (reserved?.kind === 'user' && reserved.delivery === 'discarded')
            e.firstPrompt = afterDiscard(e.items);
        }
        if (legacy && !e.pendingPrompts?.length) e.pendingPrompts = [{ text: legacy, source: 'desktop' }];
        for (const prompt of [...(e.pendingPrompts ?? [])]) {
          const item = prompt.itemId ? findItem(e, prompt.itemId) : undefined;
          // Older session files kept the references only on the transcript card.
          const images = prompt.images ?? (item?.kind === 'user' ? item.images : undefined);
          if (!images?.length) continue;
          try {
            prompt.files = await loadImages(path.dirname(this.#dir), summary.id, images);
            prompt.images = images;
          } catch {
            e.pendingPrompts = e.pendingPrompts?.filter((p) => p !== prompt) ?? [];
            if (item?.kind === 'user') putItem(e, { ...item, delivery: 'not-sent' });
            putItem(
              e,
              systemItem('error', 'A saved attachment could not be read. The message was not sent.'),
            );
          }
        }
        const waiting = new Set(e.pendingPrompts?.map((p) => p.itemId));
        for (const it of e.items) {
          if (it.kind === 'user' && it.delivery === 'queued' && !waiting.has(it.id))
            putItem(e, { ...it, delivery: 'unconfirmed' });
        }
        restore(e, wasLive);
        // Not persisted, but a sub-agent's externalId is its agent id: its guards (no prompt, no model switch…) must survive a restart.
        if (summary.origin === 'subagent' && summary.externalId) e.childExternalId = summary.externalId;
        this.#entries.set(summary.id, e);
      } catch (err) {
        this.#log.warn('could not read session file', { file: f, error: String(err) });
      }
    }
    await this.#loadTasks(repos);
  }

  async #loadTasks(repos?: RepoRegistry): Promise<void> {
    const entries = this.all();
    const roots = new Map<string, string>();
    // The project can be a linked checkout whose only chat ran in a different (even removed) worktree.
    const projects = new Map(repos?.recent().map((r) => [r.id, r.path]));
    for (const { summary: s } of entries) {
      if (s.taskRepoId) roots.set(s.repoId, s.taskRepoId);
      else if (repoIdFor(s.worktreePath) === s.repoId) projects.set(s.repoId, s.worktreePath);
    }
    for (const { summary: s } of entries) {
      const root =
        roots.get(s.repoId) ??
        (await mainTaskRepo(s.repoId, projects.get(s.repoId) ?? s.worktreePath, 'legacy-chat'));
      roots.set(s.repoId, root);
      if (root !== s.repoId) s.taskRepoId = root;
    }
    try {
      this.#tasks = await loadBoards(
        this.#taskFile,
        entries.map((e) => e.summary),
      );
    } catch (err) {
      // A damaged snapshot may contain deletions. Neither import nor expose old tasks until recovery.
      this.#log.error('repository tasks unavailable', { error: String(err) });
      this.#tasks = undefined;
      for (const e of entries) {
        e.unmigratedTask = e.summary.task;
        delete e.summary.task;
        delete e.summary.taskRevision;
      }
      return;
    }
    for (const e of entries) {
      const legacy = e.summary.task;
      const record = this.#tasks.get(taskRepo(e.summary));
      if (record) e.summary = this.#project(e.summary, record);
      if (legacy) this.save(e);
    }
  }

  /** Save soon (debounced), or now. */
  save(e: Entry, immediate = false): Promise<boolean> | undefined {
    const id = e.summary.id;
    clearTimeout(this.#saveTimers.get(id));
    this.#saveTimers.delete(id);
    if (immediate) return this.#write(e);
    this.#saveTimers.set(
      id,
      setTimeout(() => void this.#write(e), SAVE_DELAY),
    );
  }

  /** Writes per session are chained: writeJson's temp file must never be shared by two writes. */
  #write(e: Entry): Promise<boolean> {
    const id = e.summary.id;
    this.#saveTimers.delete(id);
    const prev = this.#writes.get(id) ?? Promise.resolve();
    const next = prev
      .then(async () => {
        if (!this.#entries.has(id)) return false;
        const { task: _task, taskRevision: _revision, taskOffer: _offer, ...summary } = e.summary;
        const p: Persisted = {
          summary: e.unmigratedTask ? { ...summary, task: e.unmigratedTask } : summary,
          items: e.items,
          ...(e.prunedSendIds?.length ? { prunedSendIds: e.prunedSendIds } : {}),
        };
        if (e.pendingPrompts?.length)
          p.pendingPrompts = e.pendingPrompts
            .filter((prompt) => !prompt.canDeliver)
            .map(({ text, source, itemId, images, background }) => ({
              ...(background ? { background } : {}),
              text,
              source,
              ...(images?.length ? { images } : {}),
              ...(itemId ? { itemId } : {}),
            }));
        if (e.pendingHub?.length) p.pendingHub = e.pendingHub;
        if (e.notes?.length) p.notes = e.notes;
        if (e.heldHub) p.heldHub = e.heldHub;
        if (e.firstPrompt) p.firstPrompt = e.firstPrompt;
        if (e.userTitle) p.userTitle = true;
        if (e.formerExternalIds?.length) p.formerExternalIds = e.formerExternalIds;
        await writeJson(path.join(this.#dir, `${id}.json`), p, 'compact');
        return true;
      })
      .catch((err) => {
        this.#log.error('saving session failed', { id, error: String(err) });
        return false;
      });
    this.#writes.set(id, next);
    return next;
  }

  /** Forget a session and delete its file once writes already under way have finished. */
  async remove(id: string): Promise<void> {
    this.#entries.delete(id);
    clearTimeout(this.#saveTimers.get(id));
    this.#saveTimers.delete(id);
    await this.#writes.get(id);
    this.#writes.delete(id);
    await unlink(path.join(this.#dir, `${id}.json`)).catch(() => {});
  }

  /** Write every pending save now and wait for all writes. */
  async flush(): Promise<void> {
    for (const id of [...this.#saveTimers.keys()]) {
      clearTimeout(this.#saveTimers.get(id));
      const e = this.#entries.get(id);
      if (e) void this.#write(e);
    }
    await Promise.all(this.#writes.values());
    await this.#taskWrite;
  }
}
