import { PERSONAL_BOARD, type PlanTodo } from '@aieditor/shared';
import type { ApiClient } from '../../api/client.ts';
import { promotionCheckout, version } from './logic.ts';

export function promotionDestination(item: PlanTodo, choices: { id: string }[] = []) {
  if (!item.target || item.target === PERSONAL_BOARD) return '';
  return (
    promotionCheckout(
      item,
      choices.filter((r) => r.id === item.checkout || r.id === item.target),
    ) || item.target
  );
}
export type TodoDraft = { text: string; tags: string[]; repoId?: string | null };

/**
 * Create the linked board task for a to-do. Unsaved edits from the to-do editor are saved first and
 * the task is created from the revision that save acknowledged, so the card carries the edited
 * title. A failed save creates nothing and leaves the draft with the caller. An empty `repoId`
 * creates a personal task: there is no project to look up.
 */
export async function promoteTodo(
  api: Pick<ApiClient, 'call'>,
  item: PlanTodo,
  repoId: string,
  draft?: TodoDraft,
  onSaved?: (todo: PlanTodo) => void,
) {
  const saved = draft ? await api.call('plan.saveTodo', { ...version(item), ...draft }) : undefined;
  if (saved) onSaved?.(saved);
  const project = repoId && !item.target ? await api.call('repo.get', { repoId }) : undefined;
  const { taskId } = await api.call('plan.promote', {
    ...version(saved ?? item),
    repoId: item.target === PERSONAL_BOARD ? '' : (item.target ?? repoId),
  });
  return { project, taskId, saved };
}
