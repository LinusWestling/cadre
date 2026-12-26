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
import {
  archiveTask,
  editTask,
  filterTaskLinks,
  overlapsOffer,
  restoreTask,
  type TaskChange,
  taskParent,
  taskRepo,
} from './repoTasks.ts';
import type { SessionStore } from './store.ts';

/** Repository task changes share one write queue, including offers and chat links.
 * Publish the resulting summaries without touching CLI activity or waking an idle session. */
export class SessionTasks {
  readonly #store: Pick<
    SessionStore,
    'all' | 'get' | 'require' | 'listTasks' | 'deleteArchivedTasks' | 'task' | 'saveTask'
  >;
  readonly #bus: EventBus;

  constructor(store: SessionStore, bus: EventBus) {
    this.#store = store;
    this.#bus = bus;
  }

  linkHandoff(repo: string, from: string, to: string) {
    return this.#saveTask(repo, ({ current, archived }) => {
      if (!('title' in current)) return;
      const sessionIds = [...new Set([...current.sessionIds, from, to])];
      return { current: { ...current, sessionIds, revision: current.revision + 1 }, archived };
    });
  }

  unlink(session: SessionSummary) {
    return this.#saveTask(taskRepo(session), (tasks) => filterTaskLinks(tasks, (id) => id !== session.id));
  }

  async setTaskOffer(sessionId: string, offer: HubToolInput<'offer_task'> | undefined): Promise<boolean> {
    let shown = false;
    await this.#saveTask(taskRepo(this.#store.require(sessionId).summary), () => {
      shown = this.#setTaskOffer(sessionId, offer);
      return undefined;
    });
    return shown;
  }

  #setTaskOffer(sessionId: string, offer: HubToolInput<'offer_task'> | undefined): boolean {
    const e = this.#store.require(sessionId);
    const s = e.summary;
    if (offer) {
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
    e.summary = { ...s, taskOffer: offer && { ...offer, id: randomUUID() } };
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

  archiveTask(repoId: string, revision: number) {
    return this.#saveTask(repoId, (tasks) => archiveTask(tasks, revision));
  }

  async deleteArchivedTasks(tasks: ParsedParams<'session.deleteArchivedTasks'>['tasks']) {
    await this.#store.deleteArchivedTasks(tasks);
    this.#bus.emit('session.tasksChanged', this.listTasks());
  }

  restoreTask(repoId: string, revision: number) {
    return this.#saveTask(repoId, (tasks) => restoreTask(tasks, revision));
  }

  getRepoTask(sessionId: string): SessionTask | undefined {
    const s = this.#store.get(sessionId)?.summary;
    return s && this.#store.task(taskRepo(s));
  }

  // A task edit isn't CLI activity. Keep updatedAt, inactivity timers and waiting state intact.
  async #saveTask(repo: string, change: TaskChange): Promise<void> {
    const updated = await this.#store.saveTask(repo, change);
    if (!updated) return;
    for (const summary of updated) this.#bus.emit('session.updated', summary);
    this.#bus.emit('session.tasksChanged', this.listTasks());
  }

  async updateRepoTask(
    sessionId: string,
    revision: number,
    changes: Pick<SessionTask, 'title' | 'criteria' | 'completed'> | null,
    user?: { offerId?: string },
  ): Promise<void> {
    const e = this.#store.require(sessionId);
    const repo = taskRepo(e.summary);
    let parent = e;
    while (parent.summary.parentId) parent = this.#store.require(parent.summary.parentId);
    if (e.closing || parent.closing) fail('conflict', 'This session is closing.');
    if (!taskParent(parent.summary) || taskRepo(parent.summary) !== repo)
      fail('bad_request', 'This agent has no parent chat in the repository.');
    await this.#saveTask(repo, ({ current, archived }) => {
      const task = 'title' in current ? current : undefined;
      if (user?.offerId && e.summary.taskOffer?.id !== user.offerId)
        return fail('conflict', 'This suggestion is no longer available.');
      const record = editTask(e.summary, task, revision, changes, parent.summary.id);
      // Hub edits merge in place and append new rows. Offers belong to individual chats,
      // but another agent or a child on a linked checkout edits the same repository task.
      if (!user && 'criteria' in record) {
        const added = record.criteria.slice(task?.criteria.length ?? 0);
        if (
          added.length &&
          this.#store
            .all()
            .some(
              ({ summary: s }) => s.taskOffer && taskRepo(s) === repo && overlapsOffer(s.taskOffer, added),
            )
        )
          return fail('conflict', 'Only the user can accept a pending task proposal.');
      }
      return { current: record, archived };
    });
  }

  async setTask({
    sessionId,
    revision,
    offerId,
    ...fields
  }: ParsedParams<'session.setTask'>): Promise<SessionSummary> {
    const e = this.#store.require(sessionId);
    if (!taskParent(e.summary)) return fail('bad_request', 'Only a parent chat can track a task.');
    await this.updateRepoTask(sessionId, revision, fields, { offerId });
    return e.summary;
  }
}
