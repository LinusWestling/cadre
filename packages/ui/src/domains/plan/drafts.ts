import type { PlanNote, PlanVersion } from '@aieditor/shared';
import { useSyncExternalStore } from 'react';
import { type ApiClient, ApiError } from '../../api/client.ts';
import { useApiContext } from '../../api/context.ts';
import { setUnsaved } from '../../state/unsaved.ts';
import { version } from './logic.ts';

type Draft = {
  note: PlanNote;
  submitted?: PlanNote;
  error?: Error;
  status: 'pending' | 'saving' | 'failed' | 'saved';
};
type Clock = { timer: ReturnType<typeof setTimeout>; first: number };
const sameLink = (a: PlanNote, b: PlanNote) => (a.repoId ?? null) === (b.repoId ?? null);
export function emptyNote(id: string, tags: string[] = []): PlanNote {
  return { id, text: '', tags, createdAt: 0, updatedAt: 0, archivedAt: null, revision: 0 };
}

// Each note owns a single in-flight snapshot. A newer draft inherits only the acknowledged revision.
export class NoteDrafts {
  readonly #api: Pick<ApiClient, 'call'>;
  readonly #timers = new Map<string, Clock>();
  readonly #running = new Map<string, Promise<boolean>>();
  readonly #listeners = new Set<() => void>();
  #all = new Map<string, Draft>();
  constructor(api: Pick<ApiClient, 'call'>) {
    this.#api = api;
  }
  subscribe = (cb: () => void) => {
    this.#listeners.add(cb);
    return () => {
      this.#listeners.delete(cb);
    };
  };
  snapshot = () => this.#all;
  #publish(id: string, draft?: Draft) {
    this.#all = new Map(this.#all);
    if (draft) this.#all.set(id, draft);
    else this.#all.delete(id);
    setUnsaved('note:' + id, !!draft && draft.status !== 'saved');
    for (const cb of this.#listeners) cb();
  }
  #stop(id: string) {
    clearTimeout(this.#timers.get(id)?.timer);
    this.#timers.delete(id);
  }
  textForCopy({ id, revision }: PlanVersion) {
    const draft = this.#all.get(id);
    if (draft && (draft.status !== 'saved' || draft.note.revision >= revision)) return draft.note.text;
    return this.#api.call('plan.readNote', { id }).then((note) => note.text);
  }
  /**
   * Archive a note from a row or the editor: save what is still unsaved first, then archive the
   * revision that save acknowledged. Returns undefined when the draft could not be saved, so the
   * caller keeps the text and the note stays where it is. Discarding the draft stays with the caller,
   * which knows whether newer typing arrived meanwhile.
   */
  async archive(id: string, fallback: PlanVersion) {
    if (!(await this.flush(id))) return undefined;
    const draft = this.#all.get(id);
    if (draft && draft.status !== 'saved') return;
    const note = draft?.note ?? fallback;
    return this.#api.call('plan.archiveNote', { ...version(note), archived: true });
  }
  /** Whether this device already holds `revision`, once a save on its way has been answered. */
  async wrote(id: string, revision: number) {
    await this.#running.get(id);
    const draft = this.#all.get(id);
    return !!draft && !draft.error && draft.note.revision >= revision;
  }
  discard(id: string) {
    this.#stop(id);
    this.#publish(id);
  }
  clear() {
    for (const id of this.#all.keys()) this.discard(id);
  }
  edit(note: PlanNote) {
    const { id } = note;
    const old = this.#all.get(id);
    this.#publish(id, old?.error ? { ...old, note } : { note, status: 'pending' });
    if (old?.error) return;
    const first = this.#timers.get(id)?.first ?? Date.now();
    this.#stop(id);
    this.#timers.set(id, {
      first,
      timer: setTimeout(() => void this.flush(id), Math.min(450, Math.max(0, 2000 + first - Date.now()))),
    });
  }
  async flush(id: string, retry = false): Promise<boolean> {
    this.#stop(id);
    const running = this.#running.get(id);
    if (running && !(await running)) return false;
    if (this.#running.has(id)) return this.flush(id, retry);
    const draft = this.#all.get(id);
    if (!draft || draft.status === 'saved') return true;
    if (draft.error && !retry) return false;
    const note = draft.note;
    this.#publish(id, { note, status: 'saving' });
    const save = this.#api
      .call('plan.saveNote', {
        ...version(note),
        text: note.text,
        tags: note.tags,
        // Explicit: an unlinked draft must unlink, not keep whatever the daemon stored.
        repoId: note.repoId ?? null,
      })
      .then((saved) => {
        const current = this.#all.get(id);
        if (!current) return false;
        this.#publish(
          id,
          current.note === note
            ? { note: saved, status: 'saved' }
            : { note: { ...current.note, revision: saved.revision }, status: 'pending' },
        );
        return true;
      })
      .catch((error: Error) => {
        const current = this.#all.get(id);
        if (current) this.#publish(id, { note: current.note, submitted: note, error, status: 'failed' });
        return false;
      })
      .finally(() => this.#running.delete(id));
    this.#running.set(id, save);
    return save;
  }
  discardCopy(snapshot: PlanNote) {
    if (this.#all.get(snapshot.id)?.note !== snapshot) return false;
    this.discard(snapshot.id);
    return true;
  }
  async flushAll(retry = false) {
    const results = await Promise.all([...this.#all.keys()].map((id) => this.flush(id, retry)));
    return results.every(Boolean) && ![...this.#all.values()].some((d) => d.status !== 'saved');
  }
  // Check again after awaiting the flush. A new draft can arrive while a different note is saving.
  async whenSaved(proceed: () => void) {
    if ((await this.flushAll()) && ![...this.#all.values()].some((d) => d.status !== 'saved')) proceed();
  }
  async reconnect() {
    for (const [id, draft] of this.#all) {
      if (draft.status !== 'failed' || draft.error instanceof ApiError) continue;
      try {
        const remote = await this.#api.call('plan.readNote', { id });
        if (this.#all.get(id) !== draft) continue;
        if (
          remote.text === draft.note.text &&
          JSON.stringify(remote.tags) === JSON.stringify(draft.note.tags) &&
          sameLink(remote, draft.note) &&
          !remote.archivedAt
        )
          this.#publish(id, { note: remote, status: 'saved' });
        else if (
          draft.submitted &&
          !remote.archivedAt &&
          remote.revision === draft.submitted.revision + 1 &&
          remote.text === draft.submitted.text &&
          JSON.stringify(remote.tags) === JSON.stringify(draft.submitted.tags) &&
          sameLink(remote, draft.submitted)
        ) {
          this.#publish(id, { note: { ...draft.note, revision: remote.revision }, status: 'pending' });
          void this.flush(id);
        } else if (remote.revision === draft.note.revision) void this.flush(id, true);
        else
          this.#publish(id, {
            ...draft,
            error: new ApiError({ code: 'conflict', message: 'This note changed on another device.' }),
          });
      } catch (error) {
        if (
          this.#all.get(id) === draft &&
          !draft.note.revision &&
          error instanceof ApiError &&
          error.code === 'not_found'
        )
          void this.flush(id, true);
      }
    }
  }
}
const stores = new WeakMap<ApiClient, NoteDrafts>();
export function useNoteDrafts() {
  const { api } = useApiContext();
  let drafts = stores.get(api);
  if (!drafts) {
    const store = new NoteDrafts(api);
    stores.set(api, store);
    drafts = store;
    api.onState(() => {
      if (api.state === 'unauthorized') store.clear();
      else if (api.state === 'open') void store.reconnect();
    });
  }
  const all = useSyncExternalStore(drafts.subscribe, drafts.snapshot);
  return { drafts, all, dirty: [...all.values()].filter((d) => d.status !== 'saved') };
}
