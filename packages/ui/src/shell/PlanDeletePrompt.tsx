import type { EventMap } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../api/action.ts';
import { useEvent } from '../api/hooks.ts';
import { ConfirmModal } from '../design/Modal.tsx';
import { queueDelete } from '../domains/plan/logic.ts';
import { useApp } from '../state/app.tsx';

export function PlanDeletePrompt() {
  const { api } = useApp();
  const [queue, set] = useState<EventMap['plan.deleteRequested'][]>([]);
  const item = queue[0];
  const advance = () => set((current) => current.filter((request) => request !== item));
  useEvent('plan.deleteRequested', (request) => set((current) => queueDelete(current, request)));
  useEvent('plan.access', (policy) =>
    set((current) => current.filter((request) => request.policy === policy.revision)),
  );
  const [remove, busy] = useAction(async () => {
    if (!item) return;
    const { id, revision, section, repoId } = item;
    const policy = await api.call('plan.access', {});
    if (policy.revision !== item.policy) {
      advance();
      return;
    }
    if (section === 'board')
      await api.call('session.deleteArchivedTasks', {
        confirm: true,
        tasks: [{ repoId, taskId: id, revision }],
      });
    else
      await api.call(section === 'notes' ? 'plan.deleteNotes' : 'plan.deleteTodos', {
        confirm: true,
        items: [{ id, revision }],
      });
    advance();
  });
  if (!item) return null;
  const name =
    item.section === 'board'
      ? 'archived task'
      : item.section === 'todos'
        ? 'completed to-do'
        : 'archived note';
  return (
    <ConfirmModal
      key={JSON.stringify(item)}
      title="Agent requests permanent deletion"
      body={
        <>
          “{item.session}” asked to delete the {name} “{item.title}”. This can’t be undone.
        </>
      }
      danger
      confirmLabel="Delete"
      busy={busy}
      onConfirm={() => remove()}
      onCancel={() => {
        if (!busy) advance();
      }}
    />
  );
}
