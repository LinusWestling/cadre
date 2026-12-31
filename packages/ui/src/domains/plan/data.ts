import type { IssueSync, NoteSummary, PlanTodo } from '@aieditor/shared';
import { useEvent, useRpc } from '../../api/hooks.ts';
import { createLiveValue, liveFamily, useLiveList, useLiveValue } from '../../api/live.ts';
import type { NoteDrafts } from './drafts.ts';
import { applyChange } from './logic.ts';

const todos = liveFamily<PlanTodo[]>(
  (api) => ({ initial: [], load: () => api.call('plan.listTodos', {}), on: { 'plan.todos': applyChange } }),
  false,
);
const notes = liveFamily<NoteSummary[]>(
  (api) => ({ initial: [], load: () => api.call('plan.listNotes', {}), on: { 'plan.notes': applyChange } }),
  false,
);
const access = createLiveValue({
  method: 'plan.access',
  params: {},
  on: { 'plan.access': (v, old) => (old && old.revision > v.revision ? old : v) },
});
export function useTodos() {
  return useLiveList(todos);
}
export function useNotes() {
  return useLiveList(notes);
}
export function usePlanAccess() {
  return useLiveValue(access);
}
export function useBoardRoot(repoId: string | undefined) {
  return useRpc('plan.boardRoot', repoId ? { repoId } : null);
}
export function useNoteSearch(query: string) {
  const result = useRpc('plan.listNotes', query ? { query } : null);
  useEvent('plan.notes', () => {
    if (query) result.reload();
  });
  return result;
}
/** One note's text. `drafts` knows which revisions this device wrote, so its own saves are not fetched back. */
export function useNote(id: string | undefined, drafts: Pick<NoteDrafts, 'wrote'>) {
  const result = useRpc('plan.readNote', id ? { id } : null);
  useEvent('plan.notes', (change) => {
    if (!id) return;
    if (change.removed.includes(id)) return result.reload();
    const next = change.upsert.find((x) => x.id === id);
    if (!next || next.revision <= (result.data?.revision ?? 0)) return;
    void drafts.wrote(id, next.revision).then((own) => {
      if (!own) result.reload();
    });
  });
  return result;
}

export const syncStatus = liveFamily<IssueSync[] | undefined>(
  (api) => ({
    initial: undefined,
    load: () => api.call('plan.syncStatus', {}),
    on: { 'plan.sync': (_, value) => value },
  }),
  true,
);
export function useIssueSync() {
  return useLiveValue(syncStatus);
}
