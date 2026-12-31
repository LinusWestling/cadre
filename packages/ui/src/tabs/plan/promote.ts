import type { PlanTodo } from '@aieditor/shared';
import type { ApiClient } from '../../api/client.ts';
import { version } from '../../domains/plan/logic.ts';

export type TodoDraft = { text: string; tags: string[] };

/**
 * Create the linked board task for a to-do. Unsaved edits from the to-do editor are saved first and
 * the task is created from the revision that save acknowledged, so the card carries the edited
 * title. A failed save creates nothing and leaves the draft with the caller.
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
  const project = await api.call('repo.get', { repoId });
  const { taskId } = await api.call('plan.promote', { ...version(saved ?? item), repoId });
  return { project, taskId, saved };
}
