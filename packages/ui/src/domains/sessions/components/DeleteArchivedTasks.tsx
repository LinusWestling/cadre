import type { RepoTaskSnapshot } from '@aieditor/shared';
import { createPortal } from 'react-dom';
import { ConfirmModal } from '../../../design/Modal.tsx';
import { useApp } from '../../../state/app.tsx';
import { useDeleteArchivedTasks } from '../data.ts';

export function DeleteArchivedTasks({
  tasks,
  onClose,
}: {
  tasks: RepoTaskSnapshot['archived'];
  onClose: (deleted: boolean) => void;
}) {
  const { repos, labelOf } = useApp();
  const [remove, busy] = useDeleteArchivedTasks();
  const one = tasks.length === 1 ? tasks[0] : undefined;
  const repo = one && repos.find((r) => r.id === one.repoId);
  const count = new Set(tasks.map((t) => t.repoId)).size;
  const where = repo ? labelOf(repo) : count === 1 ? 'one repository' : `${count} repositories`;
  return createPortal(
    <ConfirmModal
      title={one ? `Delete “${one.task.title}”?` : `Delete ${tasks.length} archived tasks?`}
      body={`This permanently deletes ${one ? 'the archived task and its' : 'these archived tasks and their'} criteria and evidence from ${where}. Chats, files and active tasks stay. This cannot be undone.`}
      glyph="trash"
      glyphTone="bad"
      danger
      busy={busy}
      confirmLabel="Delete permanently"
      onCancel={() => onClose(false)}
      onConfirm={async () => {
        if (await remove(tasks)) onClose(true);
      }}
      testId="delete-archived-tasks"
      confirmTestId="confirm-delete-archived-tasks"
    />,
    document.body,
  );
}
