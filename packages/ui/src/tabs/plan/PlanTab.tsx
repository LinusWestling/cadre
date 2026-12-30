import { APP_NAME, type PlanAccess, type PlanLevel } from '@aieditor/shared';
import { Activity, useLayoutEffect, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { IconButton, Segmented } from '../../design/controls.tsx';
import { usePref } from '../../design/hooks/usePref.ts';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { useBoardRoot, usePlanAccess } from '../../domains/plan/data.ts';
import { NotesView } from '../../domains/plan/NotesView.tsx';
import { useApp } from '../../state/app.tsx';
import { takeBoardRequest, usePlanMode } from '../../state/plan.ts';
import { BoardView } from './BoardView.tsx';
import { TodoView } from './TodoView.tsx';
import './plan.css';

const modes = [
  { value: 'todos', label: 'To-do', icon: 'plan' },
  { value: 'notes', label: 'Notes', icon: 'notes' },
  { value: 'board', label: 'Board', icon: 'board' },
] as const;
const grants = [
  { value: 'none', label: 'None' },
  { value: 'read', label: 'Read only' },
  { value: 'admin', label: 'Admin' },
] as const;
function Access({ initial, close }: { initial: PlanAccess; close: () => void }) {
  const { api, repo, labelOf } = useApp();
  const [project] = useState(repo);
  const root = useBoardRoot(project?.id);
  const [changes, set] = useState<Partial<Record<'todos' | 'notes' | 'board', PlanLevel>>>({});
  const board = root.data ? (initial.boards[root.data] ?? 'none') : 'none';
  const levels = { todos: initial.todos, notes: initial.notes, board, ...changes };
  const [save, busy] = useAction(async () => {
    await api.call('plan.setAccess', { ...levels, repoId: root.data, revision: initial.revision });
    close();
  });
  const dirty = levels.todos !== initial.todos || levels.notes !== initial.notes || levels.board !== board;
  return (
    <Modal
      title="Agent access"
      closeButton
      onClose={() => {
        if (!busy) close();
      }}
      className="plan-access"
      footer={
        <>
          <button type="button" className="btn ghost" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn pri" onClick={() => save()} disabled={!dirty || busy}>
            {busy ? 'Saving…' : 'Save changes'}
          </button>
        </>
      }
    >
      {modes.map(({ label, value, icon }) => (
        <div className="plan-grant" key={value}>
          <div>
            <b>
              <Icon name={icon} size="s" />
              {label}
            </b>
            <div className="t2 xs ell">
              {value === 'board' ? (project ? labelOf(project) : 'Open a repository') : 'All repositories'}
            </div>
          </div>
          {value !== 'board' || root.data ? (
            <Segmented
              value={levels[value]}
              options={busy ? grants.map((g) => ({ ...g, disabled: true })) : grants}
              ariaLabel={label}
              onChange={(v) => set({ ...changes, [value]: v })}
            />
          ) : (
            project && <span className="t2">{root.error?.message ?? 'Loading…'}</span>
          )}
        </div>
      ))}
      <div className="t2 sm">Admin can edit and archive. Permanent deletion needs your confirmation.</div>
    </Modal>
  );
}

export function PlanTab() {
  const [actions, slot] = useState<HTMLDivElement | null>(null);
  const [mode, select] = usePlanMode();
  const [initial, show] = useState<PlanAccess>();
  const access = usePlanAccess();
  const { repo, setTab, setRepo } = useApp();
  const [origin, remember] = useState<ReturnType<typeof takeBoardRequest>>();
  const [reveal, setReveal] = useState<{ id: string }>();
  useLayoutEffect(() => {
    const request = takeBoardRequest(repo?.id);
    if (request) {
      remember(request);
      setReveal(request.id ? { id: request.id } : undefined);
      select('board');
    } else if (origin && (origin.repoId !== repo?.id || mode !== 'board')) {
      remember(undefined);
      setReveal(undefined);
    }
  }, [repo?.id, mode, select, origin]);
  const [dismissed, dismiss] = usePref(`${APP_NAME}.plan.notice`, false, (v) => v === 'true');
  const tools = (
    <div className="plan-tools">
      {origin && mode === 'board' && (
        <button
          className="btn ghost"
          type="button"
          aria-label="Back to chat"
          title="Back to chat"
          onClick={() => {
            if (origin.from?.id !== repo?.id) setRepo(origin.from);
            remember(undefined);
            setReveal(undefined);
            setTab('agent');
          }}
        >
          <Icon name="cl" />
          <span>Back to chat</span>
        </button>
      )}
      <Segmented size="navigation" value={mode} options={modes} onChange={select} ariaLabel="Plan" />
      <button
        type="button"
        className="btn ghost"
        aria-label="Agent access"
        title="Agent access"
        onClick={() => show(access.value)}
        disabled={!access.value}
      >
        <Icon name="spark" />
        <span>Agent access</span>
      </button>
    </div>
  );
  return (
    <section className="panel plan grow" aria-label="Plan">
      {access.error && (
        <button type="button" className="btn" onClick={() => access.reload()}>
          Retry loading agent access
        </button>
      )}
      {!dismissed && access.value?.revision === 0 && (
        <div className="plan-notice">
          Agents now need access to read or update tasks. Choose permissions in Agent access.
          <IconButton label="Dismiss" icon="x" ghost onClick={() => dismiss(true)} />
        </div>
      )}
      <div className="plan-toolbar">
        {tools}
        <div className="plan-row" ref={slot} />
      </div>
      <Activity mode={mode === 'todos' ? 'visible' : 'hidden'}>
        <TodoView
          actions={mode === 'todos' ? actions : null}
          showBoard={(id) => {
            setReveal({ id });
            select('board');
          }}
        />
      </Activity>
      <Activity mode={mode === 'notes' ? 'visible' : 'hidden'}>
        <NotesView actions={mode === 'notes' ? actions : null} />
      </Activity>
      <Activity mode={mode === 'board' ? 'visible' : 'hidden'}>
        <BoardView actions={mode === 'board' ? actions : null} request={reveal} />
      </Activity>
      {initial && <Access initial={initial} close={() => show(undefined)} />}
    </section>
  );
}
