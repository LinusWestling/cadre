import { PERSONAL_BOARD, type PlanTodo, TASK_LIMITS } from '@aieditor/shared';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAction } from '../../api/action.ts';
import { Checkbox, IconButton } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { useApp } from '../../state/app.tsx';
import { CopyButton } from '../CopyButton.tsx';
import { useTodos } from './data.ts';
import { DeleteItems, Filter, RepoChip, Tags } from './Fields.tsx';
import { ImportIssues } from './ImportIssues.tsx';
import { inScope, matches, parseTodo, version } from './logic.ts';
import { promoteTodo, promotionDestination, type TodoDraft } from './promote.ts';
import { RepoPicker } from './RepoPicker.tsx';
import './link.css';

export function TodoView({
  actions,
  showBoard,
  scope,
  onRevealAll,
  phone = false,
  createRequest = 0,
}: {
  actions: HTMLElement | null;
  /** Open a created task on the board of `repoId`; a personal task is opened on the personal board. */
  showBoard: (taskId: string, repoId?: string) => void;
  /** undefined: every to-do; '': only unlinked ones; anything else: the to-dos of one repository. */
  scope?: string | undefined;
  /** Called after a save whose to-do is outside `scope`, so the workspace can show everything again. */
  onRevealAll?: () => void;
  phone?: boolean;
  /** Phone: the host's create counter. The new to-do entry takes focus when it grows, never on mount. */
  createRequest?: number;
}) {
  const { api, toast } = useApp();
  const { list, error, loaded, reload } = useTodos();
  const [newLink, linkNew] = useState('');
  const [filter, filterBy] = useState('');
  const [text, type] = useState('');
  const [tags, setTags] = useState('');
  const [tagEditor, toggleTags] = useState(false);
  const [expanded, expand] = useState(false);
  const [edit, editing] = useState<PlanTodo>();
  const [promote, promoting] = useState<PlanTodo>();
  const [remove, deleting] = useState<PlanTodo[]>();
  const [importing, showImport] = useState(false);
  const entry = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [pending, mark] = useState(new Map<string, PlanTodo>());
  const items = list
    .filter((x) => !x.taskId)
    .map((row) => {
      const preview = pending.get(row.id);
      return preview?.revision === row.revision ? preview : row;
    });
  const scoped = items.filter((x) => inScope(x.repoId, scope));
  const shown = scoped.filter((x) => matches(x.tags, filter));
  const active = shown.filter((x) => !x.archivedAt).sort((a, b) => a.createdAt - b.createdAt);
  const done = shown.filter((x) => x.archivedAt).sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
  const parsed = parseTodo(text, tags.split(/[ ,]+/));
  const [add, adding] = useAction(async () => {
    if (!parsed.text) return;
    // A new to-do starts unlinked, even while a repository filter is on.
    const saved = await api.call('plan.saveTodo', {
      id: crypto.randomUUID(),
      revision: 0,
      ...parsed,
      repoId: newLink || null,
    });
    if (!inScope(saved.repoId, scope)) onRevealAll?.();
    linkNew('');
    type('');
    setTags(filter);
    entry.current?.focus();
  });
  const requested = useRef(createRequest);
  useEffect(() => {
    const before = requested.current;
    requested.current = createRequest;
    if (createRequest > before) entry.current?.focus();
  }, [createRequest]);
  const [check] = useAction(async (item: PlanTodo, undo = false) => {
    mark((prev) => new Map(prev).set(item.id, { ...item, archivedAt: item.archivedAt ? null : Date.now() }));
    try {
      const saved = await api.call('plan.archiveTodo', { ...version(item), archived: !item.archivedAt });
      toast(
        (saved.archivedAt ? 'Completed “' : 'Reopened “') + item.text + '”',
        'info',
        undo ? undefined : { label: 'Undo', run: () => check(saved, true) },
      );
    } finally {
      mark((prev) => {
        const next = new Map(prev);
        next.delete(item.id);
        return next;
      });
    }
  });
  function row(item: PlanTodo) {
    const complete = !!item.archivedAt;
    return (
      <div
        key={item.id}
        className={'plan-item' + (complete ? ' complete' : '')}
        aria-busy={pending.has(item.id)}
      >
        <Checkbox
          label={(complete ? 'Reopen ' : 'Complete ') + item.text}
          on={complete}
          disabled={pending.has(item.id) || !!item.target}
          onChange={() => {
            const boxes = Array.from(
              body.current?.querySelectorAll<HTMLButtonElement>('.plan-item .chk:enabled') ?? [],
            );
            const i = boxes.indexOf(document.activeElement as HTMLButtonElement);
            if (i >= 0) (boxes[i + 1] ?? boxes[i - 1] ?? entry.current)?.focus();
            void check(item);
          }}
        />
        <div className="grow min0">
          {complete ? (
            <span>{item.text}</span>
          ) : (
            <button
              type="button"
              className="plan-title"
              disabled={!!item.target}
              onClick={() => editing(item)}
            >
              {item.text}
            </button>
          )}
          {item.source && (
            <a href={item.source.url} className="t2 xs" target="_blank" rel="noreferrer">
              {item.source.repo} #{item.source.number}
            </a>
          )}
          <RepoChip repoId={item.repoId} />
        </div>
        {/* Copy stays on the text's line instead of taking one of its own. */}
        <CopyButton label="Copy to-do" text={item.text} />
        <Tags tags={item.tags} />
        {complete ? (
          phone ? null : (
            <IconButton
              ghost
              icon="trash"
              disabled={pending.has(item.id)}
              label={'Delete ' + item.text}
              onClick={() => deleting([item])}
            />
          )
        ) : item.target ? (
          <button type="button" className="btn" onClick={() => promoting(item)}>
            Retry
          </button>
        ) : (
          <IconButton
            ghost
            icon="toBoard"
            label={'Move to board · ' + item.text}
            onClick={() => promoting(item)}
          />
        )}
      </div>
    );
  }
  return (
    <div className={'plan-scroll' + (phone ? ' phone' : '')} ref={body}>
      {/* GitHub imports and permanent deletion are desktop-only RPCs. */}
      {!phone &&
        actions &&
        createPortal(
          <button type="button" className="btn" onClick={() => showImport(true)}>
            <Icon name="download" size="s" />
            Import from GitHub
          </button>,
          actions,
        )}
      <div className="plan-todos">
        <Filter
          items={scoped}
          value={filter}
          onChange={(v) => {
            filterBy(v);
            setTags(v);
          }}
        >
          <h2>To-do</h2>
          <span className="t2 grow">{active.length} open</span>
        </Filter>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!adding) void add();
          }}
        >
          <div className="plan-entry">
            <input
              aria-label="New to-do"
              placeholder="Add a to-do, optionally with #tags"
              value={text}
              readOnly={adding}
              maxLength={500}
              ref={entry}
              onChange={(e) => type(e.target.value)}
            />
            <button
              className="btn ghost"
              type="button"
              aria-expanded={tagEditor}
              onClick={() => toggleTags(!tagEditor)}
            >
              # Tags
            </button>
            <button type="submit" className="btn pri" disabled={!parsed.text || adding}>
              <Icon name="plus" size="s" />
              {adding ? 'Adding…' : 'Add'}
            </button>
          </div>
          {(text || newLink) && <RepoPicker value={newLink} disabled={adding} onChange={linkNew} />}
          {tagEditor ? (
            <input
              className="plan-input"
              aria-label="Tags"
              placeholder="Tags separated by spaces"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
            />
          ) : (
            <Tags tags={parsed.tags} />
          )}
        </form>
        {error ? (
          <button type="button" className="btn" onClick={() => reload()}>
            Retry loading to-dos
          </button>
        ) : !loaded ? (
          <span role="status">Loading…</span>
        ) : active.length ? (
          active.map(row)
        ) : (
          <div className="plan-empty">
            {filter || scope !== undefined
              ? 'No open to-dos here.'
              : done.length
                ? 'All caught up.'
                : 'Add your first to-do above.'}
          </div>
        )}
        {!!done.length && (
          <div className="plan-completed">
            <div className="plan-row">
              <button
                type="button"
                className="btn ghost"
                onClick={() => expand(!expanded)}
                aria-expanded={expanded}
              >
                <Icon name={expanded ? 'up' : 'cd'} size="s" /> Completed · {done.length}
              </button>
              {!phone && (
                <>
                  <span className="grow" />
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={done.some((x) => pending.has(x.id))}
                    onClick={() => deleting(done)}
                  >
                    {filter ? 'Delete shown' : 'Delete all completed'}
                  </button>
                </>
              )}
            </div>
            {expanded && done.map(row)}
          </div>
        )}
      </div>
      {edit && (
        <Edit
          item={edit}
          close={() => editing(undefined)}
          show={showBoard}
          scope={scope}
          onRevealAll={onRevealAll}
        />
      )}
      {!phone && remove && <DeleteItems items={remove} close={() => deleting(undefined)} />}
      {promote && (
        <Promote
          item={promote}
          cancel={() => promoting(undefined)}
          done={() => promoting(undefined)}
          show={showBoard}
        />
      )}
      {!phone && importing && (
        <ImportIssues
          onAdded={(id) => {
            if (!inScope(id, scope)) onRevealAll?.();
            filterBy('');
          }}
          items={list}
          close={() => showImport(false)}
        />
      )}
    </div>
  );
}

function Edit({
  item,
  close,
  show,
  scope,
  onRevealAll,
}: {
  item: PlanTodo;
  close: () => void;
  show: (taskId: string, repoId?: string) => void;
  scope: string | undefined;
  onRevealAll?: () => void;
}) {
  const { api } = useApp();
  // `base` is the last acknowledged version: what a save, or a promotion's save, wrote.
  const [base, setBase] = useState(item);
  const [text, type] = useState(item.text);
  const [tags, tag] = useState(item.tags.join(' '));
  const [repoId, link] = useState(item.repoId ?? '');
  const [moving, move] = useState(false);
  const parsed = parseTodo(text, tags.split(/[ ,]+/));
  const dirty = text !== base.text || tags !== base.tags.join(' ') || repoId !== (base.repoId ?? '');
  const [save, busy] = useAction(async () => {
    // Explicit: an unlinked editor must unlink, not keep whatever the daemon stored.
    const saved = await api.call('plan.saveTodo', { ...version(base), ...parsed, repoId: repoId || null });
    setBase(saved);
    if (!inScope(saved.repoId, scope)) onRevealAll?.();
    close();
  });
  return (
    <>
      {!moving && (
        <Modal
          title="Edit to-do"
          className="plan-head"
          onClose={() => {
            if (!busy) close();
          }}
          actions={
            <>
              <CopyButton label="Copy to-do" text={text} />
              <button
                type="button"
                className="btn ghost"
                disabled={busy || !text.trim()}
                onClick={() => move(true)}
              >
                <Icon name="toBoard" size="s" />
                Move to board
              </button>
            </>
          }
          footer={
            <>
              <button type="button" className="btn ghost" disabled={busy} onClick={close}>
                Cancel
              </button>
              <button type="submit" form="plan-edit" className="btn pri" disabled={busy || !text.trim()}>
                Save
              </button>
            </>
          }
        >
          <form
            id="plan-edit"
            className="plan-stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy) void save();
            }}
          >
            <label className="plan-label">
              To-do
              <input
                readOnly={busy}
                className="plan-input"
                value={text}
                maxLength={500}
                onChange={(e) => type(e.target.value)}
              />
            </label>
            <label className="plan-label">
              Tags
              <input
                readOnly={busy}
                className="plan-input"
                value={tags}
                onChange={(e) => tag(e.target.value)}
              />
            </label>
            <div className="plan-label">
              Repository · optional
              <RepoPicker disabled={busy} value={repoId} onChange={link} />
            </div>
          </form>
        </Modal>
      )}
      {moving && (
        <Promote
          item={base}
          draft={dirty ? { ...parsed, repoId: repoId || null } : undefined}
          editor
          cancel={() => move(false)}
          done={() => {
            move(false);
            close();
          }}
          saved={(next) => {
            setBase(next);
            type(next.text);
            tag(next.tags.join(' '));
            link(next.repoId ?? '');
          }}
          show={show}
        />
      )}
    </>
  );
}

function Promote({
  item,
  draft,
  editor = false,
  cancel,
  done,
  saved,
  show,
}: {
  item: PlanTodo;
  /** Unsaved edits from the to-do editor: they are saved before the task is created. */
  draft?: TodoDraft;
  /** Opened from the to-do editor: the way back returns to it. */
  editor?: boolean;
  cancel: () => void;
  done: () => void;
  saved?: (todo: PlanTodo) => void;
  show: (taskId: string, repoId?: string) => void;
}) {
  const { api, repos, labelOf, toast } = useApp();
  // A retry stays at the destination the first attempt recorded; a new promotion starts personal.
  const [id, choose] = useState(promotionDestination(item, repos));
  const text = draft?.text ?? item.text;
  const tooLong = text.length > TASK_LIMITS.title;
  const destination = repos.find((r) => r.id === id || r.mainRepoId === id);
  const [create, busy] = useAction(async () => {
    const result = await promoteTodo(api, item, id, draft, saved);
    done();
    const board = result.project?.id ?? item.target ?? PERSONAL_BOARD;

    show(result.taskId, board);
    toast('Task created', 'info', {
      label: 'Show task',
      run: () => {
        show(result.taskId, board);
      },
    });
  });
  return (
    <Modal
      title="Move to board"
      className="plan-head"
      onClose={() => {
        if (!busy) cancel();
      }}
      footer={
        <>
          <button type="button" className="btn ghost" disabled={busy} onClick={cancel}>
            {editor ? 'Back' : 'Cancel'}
          </button>
          <button type="button" className="btn pri" onClick={() => create()} disabled={busy || tooLong}>
            {busy ? (draft ? 'Saving…' : 'Creating…') : draft ? 'Save & move' : 'Move to board'}
          </button>
        </>
      }
    >
      <div className="plan-stack">
        <b>{text}</b>
        {item.target && <span className="t2">Retrying at the destination of the first attempt.</span>}
        {tooLong && <span role="alert">Shorten the title to {TASK_LIMITS.title} characters first.</span>}
        {item.target ? null : <RepoPicker disabled={busy} value={id} onChange={choose} />}
        {/* The destination is confirmed here, before anything is saved or created. */}
        <div className="plan-destination">
          Destination → Board ·{' '}
          {destination ? labelOf(destination) : id ? 'Original repository' : 'No repository'}
          <span className="t2">
            {draft ? 'Save your edits and create a linked task.' : 'Create a linked task using this title.'}
          </span>
        </div>
      </div>
    </Modal>
  );
}
