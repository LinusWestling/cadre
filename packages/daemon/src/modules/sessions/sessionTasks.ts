import { randomUUID } from 'node:crypto';
import type { HubToolInput, ParsedParams, SessionTask } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import type { EventBus } from '../../core/events.ts';
import { taskParent, taskRepo } from './repoTasks.ts';
import type { Entry, SessionStore } from './store.ts';
import { archiveTask, restoreTask, saveTask, type TaskChange } from './taskRecords.ts';

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The user's own task lists, one per repository. Everything here is called for the user, except `offer`: an agent
 * can suggest a new task and learns only whether the suggestion is shown. All changes share one write queue.
 */
export class SessionTasks {
  readonly #store: Pick<
    SessionStore,
    | 'all'
    | 'require'
    | 'listTasks'
    | 'deleteArchivedTasks'
    | 'tasksOf'
    | 'tasksAvailable'
    | 'saveTask'
    | 'save'
  >;
  readonly #bus: EventBus;
  readonly #offers: () => boolean;
  /** Suggestions whose task is being saved: neither added twice nor dismissed meanwhile. */
  readonly #adding = new Set<string>();

  /** `offers`: suggestions an agent makes by itself are on. */
  constructor(store: SessionStore, bus: EventBus, offers: () => boolean) {
    this.#store = store;
    this.#bus = bus;
    this.#offers = offers;
  }

  /** One suggestion per chat, ever. A user who asks for a task gets one card for that message on top. */
  offer(sessionId: string, { title, items, requested }: HubToolInput<'offer_task'>): boolean {
    const e = this.#store.require(sessionId);
    const s = e.summary;
    if (e.closing || s.archived || s.taskOffer || !taskParent(s) || !this.#store.tasksAvailable) return false;
    if (requested ? !e.canAskTask : e.taskOffered || !this.#offers()) return false;
    const { tasks } = this.#store.tasksOf(taskRepo(s));
    if (Object.values(tasks).some((t) => !t.completed && sameName(t.title, title))) return false;
    if (requested) delete e.canAskTask;
    e.taskOffered = true;
    this.#setOffer(e, { id: randomUUID(), title, items });
    return true;
  }

  dismissOffer(sessionId: string, offerId: string): Promise<void> {
    // In the queue: another device may be adding the same suggestion.
    return this.#change(taskRepo(this.#store.require(sessionId).summary), () => {
      this.#setOffer(this.#offered(sessionId, offerId), undefined);
      return undefined;
    });
  }

  #offered(sessionId: string, offerId: string): Entry {
    const e = this.#store.require(sessionId);
    if (e.summary.taskOffer?.id !== offerId || this.#adding.has(offerId))
      return fail('conflict', 'This suggestion is no longer available.');
    return e;
  }

  // Not CLI activity: keep updatedAt, inactivity timers and the waiting state intact.
  #setOffer(e: Entry, taskOffer: Entry['summary']['taskOffer']) {
    e.summary = { ...e.summary, taskOffer };
    this.#store.save(e);
    this.#bus.emit('session.updated', e.summary);
  }

  listTasks() {
    return this.#store.listTasks();
  }

  async saveTask({ repoId, offer, ...edit }: ParsedParams<'session.saveTask'>): Promise<SessionTask> {
    let saved: SessionTask | undefined;
    let offered: Entry | undefined;
    const change = this.#change(repoId, (tasks) => {
      const known =
        tasks.version > 0 || this.#store.all().some(({ summary }) => taskRepo(summary) === repoId);
      if (!known) return fail('not_found', 'No such repository.');
      const e = offer && this.#offered(offer.sessionId, offer.offerId);
      if (e && taskRepo(e.summary) !== repoId)
        return fail('bad_request', 'This suggestion belongs to another repository.');
      saved = saveTask(tasks, edit);
      if (offer) this.#adding.add(offer.offerId);
      offered = e;
      return tasks;
    });
    try {
      await change;
      if (offered && offered.summary.taskOffer?.id === offer?.offerId) this.#setOffer(offered, undefined);
    } finally {
      if (offered && offer) this.#adding.delete(offer.offerId);
    }
    return saved ?? fail('internal', 'Could not save the task. Please try again.');
  }

  archiveTask(repoId: string, revision: number, taskId?: string) {
    return this.#change(repoId, (tasks) => archiveTask(tasks, revision, taskId));
  }

  restoreTask(repoId: string, revision: number, taskId?: string) {
    return this.#change(repoId, (tasks) => restoreTask(tasks, revision, taskId));
  }

  async deleteArchivedTasks(tasks: ParsedParams<'session.deleteArchivedTasks'>['tasks']) {
    await this.#store.deleteArchivedTasks(tasks);
    this.#bus.emit('session.tasksChanged', this.listTasks());
  }

  async #change(repo: string, change: TaskChange): Promise<void> {
    if (await this.#store.saveTask(repo, change)) this.#bus.emit('session.tasksChanged', this.listTasks());
  }
}
