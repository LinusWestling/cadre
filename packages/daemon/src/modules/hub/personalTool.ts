import { randomUUID } from 'node:crypto';
import { type HubToolInput, type SessionSummary, saveNote, saveTodo } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import type { HubDeps } from './service.ts';

export async function personalTool(
  { plan, sessions }: HubDeps,
  caller: SessionSummary,
  p: HubToolInput<'notes_and_todos'>,
) {
  const { section, action, id, revision } = p;
  if (!plan || caller.archived) return fail('forbidden', 'Plan is unavailable.');
  plan.require(section, !['list', 'read'].includes(action) || !!p.archived);
  if (action === 'list') return { items: plan.agentList(section, p.query, p.archived) };
  if (action === 'read') {
    const item = plan.agentList(section, '', p.archived).find((x) => x.id === id);
    if (!item) return fail('not_found', 'Item unavailable.');
    return { item: 'text' in item ? item : plan.readNote(item.id) };
  }
  if (action === 'save') {
    if (!!id !== !!revision) return fail('conflict', 'Supply both id and revision to edit.');
    const data = (section === 'notes' ? saveNote : saveTodo).safeParse({
      id: id ?? randomUUID(),
      revision: revision ?? 0,
      text: p.text,
      tags: p.tags,
    });
    if (!data.success) return fail('bad_request', 'Supply valid text and tags.');
    return { item: await plan.save(section, data.data, true) };
  }
  if (!id || !revision) return fail('conflict', 'Supply id and revision.');
  if (action === 'promote') {
    if (section !== 'todos') return fail('forbidden', 'Only to-dos can become tasks.');
    return plan.promote({ id, revision, repoId: caller.taskRepoId ?? caller.repoId }, sessions, true);
  }
  return { item: await plan.archive(section, { id, revision, archived: action === 'archive' }, true) };
}

// No deletion authority is delegated. Only an explicit desktop confirmation can call the archive owner.
export function requestPlanDelete(
  { plan, sessions, bus }: HubDeps,
  caller: SessionSummary,
  p: HubToolInput<'request_plan_delete'>,
) {
  if (!plan || caller.archived) return fail('forbidden', 'Plan is unavailable.');
  const repoId = caller.taskRepoId ?? caller.repoId;
  plan.require(p.section, true, repoId);
  const items = p.section === 'board' ? sessions.board(repoId).archived : plan.agentList(p.section, '', true);
  const item = items.find((x) => x.id === p.id && x.revision === p.revision);
  if (!item) return fail('conflict', 'Archived item changed. Review the archive.');
  const title = 'text' in item ? item.text : item.title;
  bus.emit('plan.deleteRequested', {
    ...p,
    title,
    repoId,
    session: caller.title,
    policy: plan.access.revision,
  });
  return { requested: true };
}
