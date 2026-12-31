import { randomUUID } from 'node:crypto';
import {
  type HubToolInput,
  type ParsedParams,
  type SessionSummary,
  type SessionTask,
  TASK_LIMITS,
} from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import type { EventBus } from '../../core/events.ts';
import { editTask, overlapsOffer, taskParent, taskRepo } from './repoTasks.ts';
import type { SessionStore } from './store.ts';
import {
  archiveTask,
  bind,
  boardView,
  changeBoard,
  createCard,
  filterTaskLinks,
  link,
  linkedTask,
  restoreTask,
  saveChatTask,
  type TaskChange,
} from './taskBoard.ts';
export type BoardPolicy = { level(section: 'board', repoId: string): 'none' | 'read' | 'admin' };

/** Repository task changes share one write queue, including offers and chat links.
 * Publish the resulting summaries without touching CLI activity or waking an idle session. */
export class SessionTasks {
  readonly #store: Pick<
    SessionStore,
    'all' | 'get' | 'require' | 'listTasks' | 'deleteArchivedTasks' | 'board' | 'saveTask'
  >;
  readonly #bus: EventBus;

  readonly #plan?: BoardPolicy;
  constructor(store: SessionStore, bus: EventBus, plan?: BoardPolicy) {
    this.#plan = plan;
    this.#store = store;
    this.#bus = bus;
  }

  #admin(repo: string) {
    if (this.#plan?.level('board', repo) !== 'admin') fail('forbidden', 'Board admin access is required.');
  }
  board(repo: string) {
    return boardView(this.#store.board(repo));
  }
  async createBoardTask(p: ParsedParams<'session.createBoardTask'>, guard?: () => void) {
    let taskId = '';
    await this.#saveTask(p.repoId, (board) => {
      guard?.();
      const result = createCard(board, p);
      taskId = result.taskId;
      return result.created ? board : undefined;
    });
    return { taskId };
  }
  changeBoard(p: ParsedParams<'session.changeBoard'>, guard?: () => void) {
    return this.#saveTask(
      p.repoId,
      (board, destination) => {
        guard?.();
        return changeBoard(board, p.change, destination);
      },
      p.change.kind === 'edit' ? p.change.transfer?.repoId : undefined,
    );
  }
  bindNew(p: ParsedParams<'session.bindTask'>) {
    return this.#saveTask(p.repoId, (board) => bind(board, p));
  }
  async bindTask(p: ParsedParams<'session.bindTask'>) {
    await this.#saveTask(p.repoId, (board) => {
      const e = this.#store.require(p.sessionId);
      if (e.closing || e.summary.archived || !taskParent(e.summary) || taskRepo(e.summary) !== p.repoId)
        return fail('conflict', 'Choose an active parent chat in this repository.');
      return bind(board, p);
    });
    return this.#store.require(p.sessionId).summary;
  }
  linkHandoff(repo: string, from: string, to: string) {
    return this.#saveTask(repo, (board) => {
      const source = this.#store.require(from);
      if (source.closing || taskRepo(source.summary) !== repo)
        return fail('conflict', 'The parent chat changed.');
      const task = linkedTask(board, from);
      if (!task) return;
      link(board, task, [from, to]);
      return board;
    });
  }

  unlink(session: SessionSummary) {
    return this.#saveTask(taskRepo(session), (tasks) => filterTaskLinks(tasks, (id) => id !== session.id));
  }

  async setTaskOffer(sessionId: string, offer: HubToolInput<'offer_task'> | undefined): Promise<boolean> {
    let shown = false;
    const repo = taskRepo(this.#store.require(sessionId).summary);
    await this.#saveTask(repo, () => {
      if (taskRepo(this.#store.require(sessionId).summary) !== repo) return;
      shown = this.#setTaskOffer(sessionId, offer);
      return undefined;
    });
    return shown;
  }

  #setTaskOffer(sessionId: string, offer: HubToolInput<'offer_task'> | undefined): boolean {
    const e = this.#store.require(sessionId);
    const s = e.summary;
    if (offer) {
      this.#admin(taskRepo(s));
      if (offer.taskId !== undefined && offer.taskId !== s.task?.id) return false;
      if (
        e.canOfferTask !== (s.task ? 'extend' : 'create') ||
        e.closing ||
        s.archived ||
        !taskParent(s) ||
        s.taskOffer ||
        offer.revision !== (s.taskRevision ?? 0)
      )
        return false;
      if (s.task) {
        const existing = new Set(s.task.criteria.map((c) => c.text.toLowerCase()));
        if (
          offer.title !== s.task.title ||
          offer.criteria.length + s.task.criteria.length > TASK_LIMITS.criteria ||
          new Set(offer.criteria.map((text) => text.toLowerCase())).size !== offer.criteria.length ||
          offer.criteria.some((text) => existing.has(text.toLowerCase()))
        )
          return false;
      }
      delete e.canOfferTask;
    } else if (!s.taskOffer) return false;
    // Like task edits, optional questions must not reset inactivity or put the agent into waiting.
    e.summary = { ...s, taskOffer: offer && { ...offer, taskId: s.task?.id, id: randomUUID() } };
    this.#bus.emit('session.updated', e.summary);
    return true;
  }

  // Serialize Skip with acceptance, even when both devices act at the same task revision.
  async dismissTaskOffer(sessionId: string, offerId: string): Promise<void> {
    await this.#saveTask(taskRepo(this.#store.require(sessionId).summary), () => {
      if (this.#store.require(sessionId).summary.taskOffer?.id !== offerId)
        return fail('conflict', 'This suggestion is no longer available.');
      this.#setTaskOffer(sessionId, undefined);
      return undefined;
    });
  }

  listTasks() {
    return this.#store.listTasks();
  }

  archiveTask(repoId: string, revision: number, taskId?: string) {
    return this.#saveTask(repoId, (tasks) => archiveTask(tasks, revision, taskId));
  }

  async deleteArchivedTasks(tasks: ParsedParams<'session.deleteArchivedTasks'>['tasks']) {
    for (const s of await this.#store.deleteArchivedTasks(tasks)) this.#bus.emit('session.updated', s);
    this.#bus.emit('session.tasksChanged', this.listTasks());
  }

  restoreTask(repoId: string, revision: number, taskId?: string, guard?: () => void) {
    return this.#saveTask(repoId, (tasks) => {
      guard?.();
      return restoreTask(tasks, revision, taskId);
    });
  }

  getRepoTask(sessionId: string): SessionTask | undefined {
    const s = this.#store.get(sessionId)?.summary;
    if (!s) return;
    const repo = taskRepo(s);
    let parent = s;
    while (parent.parentId) parent = this.#store.require(parent.parentId).summary;
    if (taskParent(parent) && taskRepo(parent) === repo)
      return linkedTask(this.#store.board(repo), parent.id);
  }

  // A task edit isn't CLI activity. Keep updatedAt, inactivity timers and waiting state intact.
  async #saveTask(repo: string, change: TaskChange, transfer?: string): Promise<void> {
    const updated = await this.#store.saveTask(repo, change, transfer);
    if (!updated) return;
    for (const summary of updated) this.#bus.emit('session.updated', summary);
    this.#bus.emit('session.tasksChanged', this.listTasks());
  }

  async updateRepoTask(
    sessionId: string,
    revision: number,
    changes: Pick<SessionTask, 'title' | 'criteria' | 'completed'> | null,
    options?: { user?: boolean; offerId?: string; taskId?: string; check?: () => void },
  ): Promise<void> {
    const e = this.#store.require(sessionId);
    const repo = taskRepo(e.summary);
    await this.#saveTask(repo, (board) => {
      let parent = this.#store.require(sessionId);
      while (parent.summary.parentId) parent = this.#store.require(parent.summary.parentId);
      if (e.closing || parent.closing) fail('conflict', 'This session is closing.');
      if (!taskParent(parent.summary) || taskRepo(parent.summary) !== repo || taskRepo(e.summary) !== repo)
        fail('bad_request', 'This agent has no parent chat in the repository.');
      if (!options?.user) this.#admin(repo);
      options?.check?.();
      const task = linkedTask(board, parent.summary.id);
      if (
        (options?.taskId !== undefined && options.taskId !== task?.id) ||
        (task?.revision ?? board.version) !== revision
      )
        return fail('conflict', 'This task changed. Review the current card.');
      if (options?.offerId && e.summary.taskOffer?.id !== options.offerId)
        return fail('conflict', 'This suggestion is no longer available.');
      const record = editTask(e.summary, task, revision, changes, parent.summary.id);
      // Hub edits merge in place and append new rows. Offers belong to individual chats,
      // but another agent or a child on a linked checkout edits the same repository task.
      if (!options?.user && 'criteria' in record) {
        const added = record.criteria.slice(task?.criteria.length ?? 0);
        if (
          added.length &&
          this.#store
            .all()
            .some(
              ({ summary: s }) =>
                s.taskOffer &&
                s.task?.id === task?.id &&
                taskRepo(s) === repo &&
                overlapsOffer(s.taskOffer, added),
            )
        )
          return fail('conflict', 'Only the user can accept a pending task proposal.');
      }
      return saveChatTask(board, record, parent.summary.id);
    });
  }

  async setTask({
    sessionId,
    revision,
    offerId,
    taskId,
    ...fields
  }: ParsedParams<'session.setTask'>): Promise<SessionSummary> {
    const e = this.#store.require(sessionId);
    if (!taskParent(e.summary)) return fail('bad_request', 'Only a parent chat can track a task.');
    await this.updateRepoTask(sessionId, revision, fields, { user: true, offerId, taskId });
    return e.summary;
  }
}
