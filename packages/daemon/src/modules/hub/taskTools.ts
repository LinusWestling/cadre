import type { HubToolInput, SessionSummary } from '@aieditor/shared';
import type { SessionRegistry } from '../sessions/registry.ts';
import { HubToolError } from './error.ts';

export function repoTaskTool(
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
  if ((input as { revision: number }).revision !== revision)
    throw new HubToolError('Task changed. Call get_task and merge your changes.');
  if (name === 'delete_task') {
    const latest = sessions.items(caller.id).findLast((i) => i.kind === 'user');
    if (
      caller.parentId ||
      latest?.kind !== 'user' ||
      latest.delivery !== 'sent' ||
      latest.deleteTaskRevision !== revision ||
      latest.text.trim() !== '/task delete'
    )
      throw new HubToolError('Send /task delete in a parent chat to remove the current task.');
    sessions.updateRepoTask(caller.id, revision, null);
  } else {
    const patch = input as HubToolInput<'update_task'>;
    const criteria = [...(task?.criteria ?? [])];
    for (const change of patch.criteria) {
      if (change.met && !change.evidence)
        throw new HubToolError('Add evidence before marking a criterion met.');
      const index = criteria.findIndex((c) => c.text.toLowerCase() === change.text.toLowerCase());
      if (index < 0) criteria.push(change);
      else criteria[index] = { ...change, evidence: change.evidence || criteria[index]?.evidence || '' };
    }
    if (patch.completed && criteria.some((c) => !c.met || !c.evidence.trim()))
      throw new HubToolError('Verify every criterion with evidence before completion.');
    sessions.updateRepoTask(caller.id, revision, {
      title: patch.title,
      criteria,
      completed: patch.completed,
    });
  }
  return snapshot();
}
