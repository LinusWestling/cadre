import type { HubToolInput, SessionSummary, SessionTask } from '@aieditor/shared';
import type { SessionRegistry } from '../sessions/registry.ts';
import { HubToolError } from './error.ts';

export async function repoTaskTool(
  sessions: SessionRegistry,
  caller: SessionSummary,
  name: 'get_task' | 'update_task' | 'delete_task',
  input: unknown,
) {
  const snapshot = () => ({
    task: sessions.getRepoTask(caller.id) ?? null,
    revision: sessions.get(caller.id)?.taskRevision ?? 0,
  });
  const { task, revision } = snapshot();
  if (name === 'get_task') return { task, revision };
  const ref = input as { revision: number; taskId?: string };
  if ((ref.taskId !== undefined && ref.taskId !== task?.id) || ref.revision !== revision)
    throw new HubToolError('Task changed. Call get_task and merge your changes.');
  if (name === 'delete_task') {
    const check = () => {
      const latest = sessions.items(caller.id).findLast((i) => i.kind === 'user');
      if (
        caller.parentId ||
        latest?.kind !== 'user' ||
        latest.delivery !== 'sent' ||
        !task ||
        latest.deleteTaskId !== task.id ||
        latest.deleteTaskRevision !== revision ||
        latest.deleteTaskRepoId !== (caller.taskRepoId ?? caller.repoId) ||
        latest.text.trim() !== '/task delete'
      )
        throw new HubToolError('Send /task delete in a parent chat to remove the current task.');
    };
    check();
    await sessions.updateRepoTask(caller.id, revision, null, { taskId: task?.id, check });
  } else {
    const patch = input as HubToolInput<'update_task'>;
    const criteria = [...(task?.criteria ?? [])];
    for (const { index: requested, ...change } of patch.criteria) {
      if (change.met && !change.evidence)
        throw new HubToolError('Add evidence before marking a criterion met.');
      const sameText = (c: typeof change) => c.text.toLowerCase() === change.text.toLowerCase();
      const index = requested ?? criteria.findIndex(sameText);
      if (requested !== undefined) {
        const original = task?.criteria[requested];
        if (!original || !sameText(original))
          throw new HubToolError('Criterion index and text must match get_task.');
      } else if (index !== criteria.findLastIndex(sameText)) {
        throw new HubToolError('Multiple criteria match. Include the zero-based index from get_task.');
      }
      if (index < 0) criteria.push(change);
      else criteria[index] = { ...change, evidence: change.evidence || criteria[index]?.evidence || '' };
    }
    if (patch.completed && criteria.some((c) => !c.met || !c.evidence.trim()))
      throw new HubToolError('Verify every criterion with evidence before completion.');
    // MCP dispatches the whole batch synchronously. Queue every offer before this edit,
    // even if update_task was first. Sessions checks live proposals inside the write queue.
    await Promise.resolve();
    await sessions.updateRepoTask(
      caller.id,
      revision,
      {
        title: patch.title,
        criteria,
        completed: patch.completed,
      },
      { taskId: task?.id },
    );
  }
  return snapshot();
}
