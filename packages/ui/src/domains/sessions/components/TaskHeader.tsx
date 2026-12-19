import { PROVIDERS, type SessionSummary, type SessionTask } from '@aieditor/shared';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAction } from '../../../api/action.ts';
import { IconButton } from '../../../design/controls.tsx';
import { useEscape } from '../../../design/hooks/useEscape.ts';
import { useFocusReturn } from '../../../design/hooks/useFocusReturn.ts';
import { Avatar, Icon } from '../../../design/Icon.tsx';
import { Disclosure } from '../../../design/layout.tsx';
import { ConfirmModal, Modal } from '../../../design/Modal.tsx';
import { Menu, type MenuItem } from '../../../design/Popover.tsx';
import { RollingNumber } from '../../../design/RollingNumber.tsx';
import { Sheet } from '../../../design/Sheet.tsx';
import { useApp } from '../../../state/app.tsx';
import { useSaveTask } from '../data.ts';
import { laneSessions } from '../lanes.ts';
import { lastHandoff, taskParents, taskStatus } from '../task.ts';
import { TaskCriterion } from './TaskCriterion.tsx';
import { TaskEditor } from './TaskEditor.tsx';
import { TaskRing } from './TaskPin.tsx';
import './task.css';

interface TaskProps {
  session: SessionSummary;
  task?: SessionTask;
  phone?: boolean;
  checks?: string;
  sessions: SessionSummary[];
  checkout?: string;
  creating: boolean;
  expanded: boolean;
  setExpanded: (open: boolean) => void;
  onCancel: () => void;
  onOpen: (id: string) => void;
  onContinue?: () => void;
  onReview?: () => void;
  onAsk?: (text: string) => void;
}

export function TaskHeader(props: TaskProps) {
  const { session, task, phone, checks, creating, setExpanded, onCancel } = props;
  const [editing, setEditing] = useState<'edit' | 'evidence'>();
  useEffect(() => {
    if (!task && props.expanded) setExpanded(false);
  }, [task, props.expanded, setExpanded]);
  // The editor always occupies the same slot. A concurrent creation or removal cannot remount it.
  return (
    <>
      {(creating || editing) && (
        <TaskEditor
          session={session}
          task={task}
          phone={phone}
          checks={checks}
          evidenceOnly={editing === 'evidence'}
          onClose={(saved) => {
            onCancel();
            setEditing(undefined);
            if (saved) setExpanded(true);
          }}
        />
      )}
      {task && (
        <TrackedTask
          {...props}
          task={task}
          expanded={props.expanded && !editing && !creating}
          onEdit={setEditing}
        />
      )}
    </>
  );
}

function TrackedTask(props: TaskProps & { task: SessionTask; onEdit: (mode: 'edit' | 'evidence') => void }) {
  const { session, task, phone, expanded, setExpanded, onEdit } = props;
  const [confirm, setConfirm] = useState<{ action: 'remove' | 'finish'; snapshot: SessionTask }>();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const { api } = useApp();
  const [remove, removing] = useAction(async (revision: number) => {
    await api.call('session.deleteTask', { sessionId: session.id, revision, confirm: true });
    setConfirm(undefined);
    setExpanded(false);
  });
  const [save, busy] = useSaveTask(session.id);
  const setComplete = async (snapshot: SessionTask) => {
    if (await save({ ...snapshot, completed: !snapshot.completed })) {
      setConfirm(undefined);
      setExpanded(snapshot.completed);
    }
  };
  const header = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    // Measure the whole chat panel, including the inspector, as the sessions divider moves.
    const panel = header.current?.closest('.panel');
    if (!panel || phone) return;
    const measure = () => setWide(panel.clientWidth >= 820);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [phone]);
  const close = () => setExpanded(false);
  const showing = expanded && !confirm;
  const closeButton = useRef<HTMLButtonElement>(null);
  useFocusReturn(showing && wide, '.task-inspector');
  useLayoutEffect(() => {
    if (showing && wide) closeButton.current?.focus({ preventScroll: true });
  }, [showing, wide]);
  useEscape(close, showing && wide);
  const previous = useRef(task.completed);
  useEffect(() => {
    if (task.completed && !previous.current) {
      setMenu(null);
      setExpanded(false);
    }
    previous.current = task.completed;
  }, [task.completed, setExpanded]);
  const { label, next, count, total, open } = taskStatus(task);
  const actions: MenuItem[] = [
    { label: 'Edit title and criteria', icon: 'edit', run: () => onEdit('edit') },
    { label: 'Attach evidence', icon: 'clip', run: () => onEdit('evidence') },
    ...(!task.completed && open.length
      ? [
          {
            label: `Complete with ${open.length} open ${open.length === 1 ? 'item' : 'items'}…`,
            icon: 'check',
            run: () => setConfirm({ action: 'finish', snapshot: task }),
          },
        ]
      : []),
    {
      label: 'Remove tracking…',
      icon: 'trash',
      divider: true,
      danger: true,
      run: () => setConfirm({ action: 'remove', snapshot: task }),
    },
  ];
  const title = (
    <div className="row">
      <Icon name="layers" />
      Task
      <span className="sp" />
      <IconButton
        icon="more"
        label="Task actions"
        ghost
        disabled={busy}
        aria-expanded={!!menu}
        onClick={(e) => setMenu(e.currentTarget)}
      />
    </div>
  );
  const details = showing && (
    <TaskDetails
      {...props}
      task={task}
      busy={busy}
      onComplete={() => void setComplete(task)}
      onToggle={(index) =>
        void save({
          ...task,
          criteria: task.criteria.map((c, i) => (i === index ? { ...c, met: !c.met } : c)),
        })
      }
    />
  );
  const deleting = confirm?.action === 'remove';
  return (
    <>
      <div className="task-head" ref={header}>
        <button
          type="button"
          className="bare task-line"
          data-testid="task-header"
          aria-expanded={showing}
          aria-haspopup={wide ? undefined : 'dialog'}
          title={task.title}
          onClick={() => setExpanded(!expanded)}
        >
          <TaskRing task={task} />
          <span className="grow">
            <span className="row">
              <span className="ell b">{task.title}</span>
              <RollingNumber className="t2 sm" value={`${count}/${total} verified`} />
            </span>
            <span className="ell t2 sm" title={next?.text}>
              {next && !task.completed ? `Next · ${next.text}` : label}
            </span>
          </span>
          {!phone && <span className="sm t2">{showing ? 'Hide details' : 'Details'}</span>}
          <Icon name={showing ? 'cl' : 'cr'} size="s" />
        </button>
        {task.completed && !phone && !showing && (
          <button className="btn sm" type="button" disabled={busy} onClick={() => void setComplete(task)}>
            Reopen task
          </button>
        )}
      </div>
      {showing &&
        (phone ? (
          <Sheet title={title} onClose={close} tall testId="ph-task">
            {details}
          </Sheet>
        ) : wide ? (
          <aside className="task-inspector" aria-label="Task details" data-testid="task-inspector">
            <div className="row task-inspector-head">
              {title}
              <IconButton ref={closeButton} icon="x" label="Close task" ghost onClick={close} />
            </div>
            {details}
          </aside>
        ) : (
          <Modal title={title} onClose={close} closeButton testId="task-details">
            {details}
          </Modal>
        ))}
      {showing &&
        menu &&
        (phone ? (
          <Sheet title="Task actions" onClose={() => setMenu(null)}>
            {actions.map((item) => (
              <button
                key={item.label}
                className={`btn${item.danger ? ' danger' : ''}`}
                type="button"
                onClick={() => {
                  setMenu(null);
                  item.run();
                }}
              >
                {item.label}
              </button>
            ))}
          </Sheet>
        ) : (
          <Menu anchor={menu} align="right" width={260} items={actions} onClose={() => setMenu(null)} />
        ))}
      {confirm && (
        <ConfirmModal
          title={deleting ? 'Remove tracking?' : 'Complete with open criteria?'}
          body={
            deleting ? (
              <>
                This removes “{confirm.snapshot.title}” and its criteria and evidence from every chat and
                worktree in this repository. Chats and files stay.
              </>
            ) : (
              <>
                “{confirm.snapshot.title}” has {taskStatus(confirm.snapshot).open.length} unverified{' '}
                {taskStatus(confirm.snapshot).open.length === 1 ? 'criterion' : 'criteria'}. Completing now
                leaves those items unverified.
              </>
            )
          }
          glyph={deleting ? 'trash' : 'warn'}
          glyphTone={deleting ? 'bad' : 'warn'}
          danger={deleting}
          confirmLabel={deleting ? 'Remove tracking' : 'Complete anyway'}
          busy={removing || busy}
          onCancel={() => setConfirm(undefined)}
          onConfirm={() =>
            deleting ? void remove(confirm.snapshot.revision) : void setComplete(confirm.snapshot)
          }
          testId={deleting ? 'task-delete' : 'task-finish'}
          confirmTestId={deleting ? 'confirm-task-delete' : 'confirm-task-finish'}
        />
      )}
    </>
  );
}

function TaskDetails({
  task,
  sessions,
  session,
  phone,
  checkout,
  onOpen,
  onContinue,
  onReview,
  onAsk,
  setExpanded,
  onComplete,
  busy,
  onToggle,
}: TaskProps & {
  task: SessionTask;
  onComplete: () => void;
  busy: boolean;
  onToggle: (index: number) => void;
}) {
  const [linked, setLinked] = useState(false);
  const { repos, labelOf } = useApp();
  const repo = repos.find((r) => r.id === (session.taskRepoId ?? session.repoId));
  const { parents, current } = taskParents(task, new Map(sessions.map((s) => [s.id, s])));
  const handoff = lastHandoff(parents);
  const chats = parents.flatMap((p) => [p, ...laneSessions(sessions, p.id).map((lane) => lane.s)]);
  const { open, verified, progress, next, ready, label } = taskStatus(task);
  const go = (id: string) => {
    setExpanded(false);
    if (id === session.id) onContinue?.();
    else onOpen(id);
  };
  const section = (name: string, rows: typeof open) =>
    rows.length > 0 && (
      <div>
        <div className="task-section sm t2">{name}</div>
        {rows.map(({ criterion, index }) => (
          <TaskCriterion
            key={`${index}-${criterion.text}`}
            criterion={criterion}
            phone={phone}
            busy={busy}
            onToggle={() => onToggle(index)}
          />
        ))}
      </div>
    );
  return (
    <div className="task-content">
      <div className="task-body stack gap-3">
        <div className="stack gap-1">
          <strong className="lg">{task.title}</strong>
          <div className="t2 sm">{repo ? labelOf(repo) : 'Repository'} · All worktrees</div>
          {!!task.mergedTitles?.length && (
            <div className="t2 sm">Includes earlier tasks · {task.mergedTitles.join(' · ')}</div>
          )}
        </div>
        <div className="stack gap-1">
          <span className="task-meter" aria-hidden="true">
            {task.criteria.map((_, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: each segment represents one fixed position
              <i className={index < verified.length ? 'met' : ''} key={index} />
            ))}
          </span>
          <div className="row wrap">
            <RollingNumber value={progress} />
            {(task.completed || ready) && <span className="sm t2">· {label}</span>}
          </div>
        </div>
        {section('Still to verify', open)}
        {section('Verified', verified)}
        {chats.length > 0 && (
          <Disclosure
            label="Linked chats"
            meta={<RollingNumber value={chats.length} />}
            open={linked}
            onToggle={() => setLinked(!linked)}
          >
            {chats.map((s) => (
              <button
                type="button"
                className="bare task-chat"
                key={s.id}
                onClick={() => go(s.id)}
                title={s.title}
                aria-current={s.id === session.id}
              >
                <Avatar provider={s.provider} size="s" />
                <span className="ell grow">{s.title}</span>
                <span className="t2 sm">
                  {s.archived
                    ? 'Archived'
                    : current?.id === s.id
                      ? 'Current'
                      : parents.some((p) => p.handoffFromId === s.id)
                        ? 'Handoff'
                        : ''}
                </span>
                <Icon name="cr" size="s" />
              </button>
            ))}
            {handoff && <div className="t2 sm">{handoff}</div>}
          </Disclosure>
        )}
        {current && current.id !== session.id && !current.archived && !task.completed && (
          <button className="btn sm ghost" type="button" onClick={() => go(current.id)}>
            Continue in {current.title}
          </button>
        )}
        {checkout && <div className="t2 sm">This checkout · {checkout}</div>}
      </div>
      <div className="row wrap task-actions">
        {onReview && (
          <button type="button" className="btn sm" onClick={onReview}>
            Review changes
          </button>
        )}
        {task.completed || ready ? (
          <button type="button" className="btn sm pri" disabled={busy} onClick={onComplete}>
            {task.completed ? 'Reopen task' : 'Mark complete'}
          </button>
        ) : (
          next &&
          onAsk && (
            <button
              type="button"
              className="btn sm pri"
              onClick={() => {
                setExpanded(false);
                onAsk(next.text);
              }}
            >
              Ask {PROVIDERS[session.provider].label} to verify
            </button>
          )
        )}
      </div>
    </div>
  );
}
