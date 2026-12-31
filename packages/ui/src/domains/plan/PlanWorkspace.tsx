import { APP_NAME, type PlanAccess, type PlanLevel } from '@aieditor/shared';
import { Activity, type ReactNode, useLayoutEffect, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { IconButton, Segmented } from '../../design/controls.tsx';
import { usePref } from '../../design/hooks/usePref.ts';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { Pane } from '../../design/Pane.tsx';
import { useBoardRoot, usePlanAccess } from '../../domains/plan/data.ts';
import {
  ACCESS_LEVELS,
  ACCESS_SCOPES,
  type AccessKey,
  type AccessLevels,
  accessChanges,
} from '../../domains/plan/logic.ts';
import { NotesView } from '../../domains/plan/NotesView.tsx';
import { useApp } from '../../state/app.tsx';
import { takeBoardRequest, usePlanMode } from '../../state/plan.ts';
import { BoardView } from './BoardView.tsx';
import { RepoPicker } from './RepoPicker.tsx';
import { TodoView } from './TodoView.tsx';
import './plan.css';

const modes = [
  { value: 'todos', label: 'To-do', icon: 'plan' },
  { value: 'notes', label: 'Notes', icon: 'notes' },
  { value: 'board', label: 'Board', icon: 'board' },
] as const;
function Access({ initial, close, scope }: { scope?: string; initial: PlanAccess; close: () => void }) {
  const { api, repo, repos, labelOf } = useApp();
  const [project] = useState(scope === undefined ? repo : repos.find((r) => r.id === scope));
  const root = useBoardRoot(project?.id);
  const [changes, set] = useState<Partial<Record<AccessKey, PlanLevel>>>({});
  const board = root.data ? (initial.boards[root.data] ?? 'none') : 'none';
  const before: AccessLevels = { todos: initial.todos, notes: initial.notes, board };
  const levels: AccessLevels = { ...before, ...changes };
  const [save, busy] = useAction(async () => {
    await api.call('plan.setAccess', { ...levels, repoId: root.data, revision: initial.revision });
    close();
  });
  const pending = accessChanges(before, levels);
  const grant = ({ key, label, icon, scope }: (typeof ACCESS_SCOPES)[number]) => (
    <div className="plan-grant" key={key}>
      <b>
        <Icon name={icon} size="s" />
        {label}
      </b>
      {scope === 'repository' && !root.data ? (
        project && <span className="t2">{root.error?.message ?? 'Loading…'}</span>
      ) : (
        <Segmented
          value={levels[key]}
          options={busy ? ACCESS_LEVELS.map((level) => ({ ...level, disabled: true })) : ACCESS_LEVELS}
          ariaLabel={label}
          onChange={(v) => set({ ...changes, [key]: v })}
        />
      )}
    </div>
  );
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
          <button type="button" className="btn pri" onClick={() => save()} disabled={!pending.length || busy}>
            {busy ? 'Saving…' : 'Save changes'}
          </button>
        </>
      }
    >
      {/* The scope is the heading, not a subtitle: what is global and what belongs to this repository. */}
      <div className="plan-access-group">
        <h3>All repositories</h3>
        {ACCESS_SCOPES.filter((scope) => scope.scope === 'global').map(grant)}
      </div>
      <div className="plan-access-group">
        <h3>{project ? `This repository · ${labelOf(project)}` : 'This repository'}</h3>
        {ACCESS_SCOPES.filter((scope) => scope.scope === 'repository').map(grant)}
      </div>
      {!!pending.length && (
        <div className="plan-access-summary" role="status">
          {pending.map((change) => (
            <div key={change.key}>{change.text}</div>
          ))}
        </div>
      )}
      <div className="t2 sm plan-access-note">
        Admin can edit and archive. Permanent deletion needs your confirmation.
      </div>
    </Modal>
  );
}

type Phone = { header: (picker: ReactNode) => ReactNode };
export function PlanWorkspace({ phone }: { phone?: Phone }) {
  return phone ? <Workspace phone={phone} /> : <DesktopPlan />;
}
function DesktopPlan() {
  const access = usePlanAccess();
  return <Workspace access={access} />;
}
function Workspace({ phone, access }: { phone?: Phone; access?: ReturnType<typeof usePlanAccess> }) {
  const [scope, filter] = useState<string>();
  const [creates, create] = useState({ todos: 0, notes: 0, board: 0 });
  const reset = () => filter(undefined);
  const shared = { scope, phone: !!phone, onRevealAll: reset };
  const picker = (
    <RepoPicker
      filter
      value={scope}
      onChange={(v) => {
        filter(v);
        setReveal(undefined);
      }}
    />
  );

  const [actions, slot] = useState<HTMLDivElement | null>(null);
  const [mode, select] = usePlanMode();
  const [initial, show] = useState<PlanAccess>();

  const { repo, setTab, setRepo } = useApp();
  const [origin, remember] = useState<ReturnType<typeof takeBoardRequest>>();
  const [reveal, setReveal] = useState<{ id: string }>();
  useLayoutEffect(() => {
    if (phone) return;
    const request = takeBoardRequest(repo?.id);
    if (request) {
      filter(request.repoId);
      remember(request);
      setReveal(request.id ? { id: request.id } : undefined);
      select('board');
    } else if (origin && (origin.repoId !== repo?.id || mode !== 'board')) {
      remember(undefined);
      setReveal(undefined);
    }
  }, [repo?.id, mode, select, origin, phone]);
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
    </div>
  );
  // Agent access belongs with the page actions, not with the view switch: it stays with them when
  // the toolbar wraps onto a second row.
  const pageActions = access && (
    <div className="plan-actions">
      <button
        type="button"
        className="btn ghost access"
        aria-label="Agent access"
        title="Agent access"
        onClick={() => show(access.value)}
        disabled={!access.value}
      >
        <Icon name="spark" />
        <span>Agent access</span>
      </button>
      <div className="plan-row" ref={slot} />
    </div>
  );
  // The phone draws a plain section; the desktop view stands on a pinned pane.
  const Surface = phone ? 'section' : Pane;
  return (
    <Surface data-mode={mode} className={phone ? 'plan plan-phone grow' : 'plan grow'} aria-label="Plan">
      {access?.error && (
        <button type="button" className="btn" onClick={() => access.reload()}>
          Retry loading agent access
        </button>
      )}
      {!dismissed && access?.value?.revision === 0 && (
        <div className="plan-notice">
          Agents now need access to read or update tasks. Choose permissions in Agent access.
          <IconButton label="Dismiss" icon="x" ghost onClick={() => dismiss(true)} />
        </div>
      )}
      {phone ? (
        <>
          {phone.header(picker)}
          {tools}
          <button
            type="button"
            className="btn pri plan-fab"
            aria-label={mode === 'board' ? 'New task' : mode === 'todos' ? 'New to-do' : 'New note'}
            onClick={() => create((prev) => ({ ...prev, [mode]: prev[mode] + 1 }))}
          >
            <Icon name="plus" size="l" />
          </button>
        </>
      ) : (
        <div className="plan-toolbar">
          {tools}
          {picker}
          {pageActions}
        </div>
      )}
      <Activity mode={mode === 'todos' ? 'visible' : 'hidden'}>
        <TodoView
          {...shared}
          createRequest={creates.todos}
          actions={mode === 'todos' ? actions : null}
          showBoard={(id) => {
            reset();
            setReveal({ id });
            select('board');
          }}
        />
      </Activity>
      <Activity mode={mode === 'notes' ? 'visible' : 'hidden'}>
        <NotesView {...shared} createRequest={creates.notes} actions={mode === 'notes' ? actions : null} />
      </Activity>
      <Activity mode={mode === 'board' ? 'visible' : 'hidden'}>
        <BoardView
          {...shared}
          onRevealAll={(id) => {
            reset();
            setReveal({ id });
          }}
          createRequest={creates.board}
          actions={mode === 'board' ? actions : null}
          request={reveal}
        />
      </Activity>
      {initial && <Access scope={scope} initial={initial} close={() => show(undefined)} />}
    </Surface>
  );
}
