import type { EventMap } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../api/action.ts';
import { useEvent } from '../api/hooks.ts';
import { ConfirmModal } from '../design/Modal.tsx';
import { useApp } from '../state/app.tsx';

export function PlanDeletePrompt() {
  const { api } = useApp();
  const [item, show] = useState<EventMap['plan.deleteRequested']>();
  useEvent('plan.deleteRequested', (request) => show((current) => current ?? request));
  useEvent('plan.access', () => show(undefined));
  const [remove, busy] = useAction(async () => {
    if (!item) return;
    const { id, revision, section, repoId } = item;
    const policy = await api.call('plan.access', {});
    if (policy.revision !== item.policy) {
      show(undefined);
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
    show(undefined);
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
        if (!busy) show(undefined);
      }}
    />
  );
}
