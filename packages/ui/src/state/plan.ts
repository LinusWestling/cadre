import { APP_NAME, type RepoInfo } from '@aieditor/shared';
import { usePref } from '../design/hooks/usePref.ts';
export type PlanMode = 'todos' | 'notes' | 'board';
export function usePlanMode() {
  return usePref<PlanMode>(`${APP_NAME}.plan.mode`, 'todos', (v) =>
    v === 'notes' || v === 'board' ? v : 'todos',
  );
}

// The Agent sidebar can open Plan before its Activity has mounted. Only the latest destination matters.
type BoardRequest = { repoId: string; id?: string; from: RepoInfo | null };
let pending: BoardRequest | undefined;
export function requestBoard(repoId: string, id: string | undefined, from: RepoInfo | null) {
  pending = { repoId, id, from };
}
export function takeBoardRequest(repoId: string | undefined) {
  const request = pending;
  pending = undefined;
  return request?.repoId === repoId ? request : undefined;
}
