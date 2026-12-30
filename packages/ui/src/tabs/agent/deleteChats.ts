import { BACKEND_PROVIDER, type BackendId, PROVIDERS, type SessionSummary } from '@aieditor/shared';
import { deletionSet } from '../../domains/sessions/archive.ts';
import { isSubagent } from '../../domains/sessions/lanes.ts';
import type { ArchivedTasks } from './sidebar/archiveList.ts';

export function archiveDeletion(all: SessionSummary[], requested: string[], tasks: ArchivedTasks = []) {
  const gone = deletionSet(all, requested);
  if (!gone.size && !tasks.length) return null;
  // Do not submit a blocked parent if its active child disappears during confirmation.
  const ids = requested.filter((id) => gone.has(id));
  const chats = all.filter((s) => gone.has(s.id) && !isSubagent(s)).length || gone.size;
  const count = tasks.length;
  const one =
    chats + count === 1 ? (tasks[0]?.task.title ?? all.find((s) => s.id === ids[0])?.title) : undefined;
  const title = one
    ? `“${one}”`
    : [
        chats && `${chats} archived ${chats === 1 ? 'chat' : 'chats'}`,
        count && `${count} archived ${count === 1 ? 'task' : 'tasks'}`,
      ]
        .filter(Boolean)
        .join(' and ');
  const body = [
    chats &&
      `This removes ${chats === 1 ? 'the chat, its' : 'the chats, their'} images and sub-agents from this app and the agent’s history on this computer.`,
    count &&
      (count === 1
        ? 'This permanently deletes the task, its criteria and evidence.'
        : 'This permanently deletes the tasks, their criteria and evidence.'),
    requested.length > ids.length && 'Chats with active sub-sessions will stay.',
    count && !chats ? 'Chats, files and active tasks stay.' : 'Files and active tasks stay.',
    'This cannot be undone.',
  ]
    .filter(Boolean)
    .join(' ');
  return { ids, tasks, title, body };
}

// Session removal events update the list and selection. Cleanup of agent history can finish much later.
export async function deleteArchived(
  { ids, tasks }: { ids: string[]; tasks: ArchivedTasks },
  removeTasks: (tasks: ArchivedTasks) => Promise<boolean | undefined>,
  dismiss: () => void,
  removeChats: (ids: string[]) => Promise<{ deleted: number; keptBy: BackendId[] }>,
  toast: (text: string, level: 'info' | 'error') => void,
) {
  // A refused or stale task revision must stop the entire mixed selection.
  const allowed = !tasks.length || (await removeTasks(tasks));
  dismiss();
  if (!allowed || !ids.length) return;
  const { deleted, keptBy } = await removeChats(ids);
  if (deleted > 1) toast(`Deleted ${deleted} chats`, 'info');
  const kept = [...new Set(keptBy.map((b) => PROVIDERS[BACKEND_PROVIDER[b]].label))];
  if (kept.length) toast(`Deleted from this app. ${kept.join(' and ')} still has its own copy.`, 'error');
}
