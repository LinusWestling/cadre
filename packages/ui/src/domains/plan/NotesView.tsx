import type { NoteSummary, PlanNote } from '@aieditor/shared';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAction } from '../../api/action.ts';
import { ApiError } from '../../api/client.ts';
import { Checkbox, IconButton } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { useApp } from '../../state/app.tsx';
import { CopyButton } from '../CopyButton.tsx';
import { useNote, useNoteSearch, useNotes } from './data.ts';
import { emptyNote, useNoteDrafts } from './drafts.ts';
import { DeleteItems, Filter, RepoChip, Tags } from './Fields.tsx';
import { inScope, matches, tagList, version } from './logic.ts';
import { RepoPicker } from './RepoPicker.tsx';
import './notes.css';

type Target = { id: string; fresh?: boolean; tag?: string };

export function NotesView({
  actions,
  scope,
  onRevealAll,
  phone = false,
  createRequest = 0,
}: {
  actions?: HTMLElement | null;
  /** undefined: every note; '': only unlinked notes; anything else: the notes of one repository. */
  scope?: string | undefined;
  /** Called after a save whose note is outside `scope`, so the workspace can show everything again. */
  onRevealAll?: () => void;
  phone?: boolean;
  /** Phone: the host's create counter. A new note opens when it grows, never on mount. */
  createRequest?: number;
}) {
  const { api, toast } = useApp();
  const { list, loaded, error, reload } = useNotes();
  const { drafts, all } = useNoteDrafts();
  const [target, select] = useState<Target>();
  const [inputQuery, search] = useState('');
  const query = inputQuery.trim();
  const [filter, filterBy] = useState('');
  const [archived, archive] = useState(false);
  const [managing, manage] = useState(false);
  const [marked, mark] = useState<NoteSummary[]>([]);
  const [remove, deleting] = useState<NoteSummary[]>();
  const searchResult = useNoteSearch(query);
  const [restore, busy] = useAction(async (item: NoteSummary) => {
    await api.call('plan.archiveNote', { ...version(item), archived: false });
    toast('Note restored');
  });
  const close = () => select(undefined);
  const [undo] = useAction(async (n: PlanNote) => {
    await api.call('plan.archiveNote', { ...version(n), archived: false });
    toast('Note restored');
  });
  // A row archives through the same owner as the editor: unsaved text is saved first, and a note
  // that could not be saved stays in the list with its draft.
  const [archiveRow, archiving] = useAction(async (item: NoteSummary) => {
    const result = await drafts.archive(item.id, item);
    if (!result) return;
    select((current) => (current?.id === item.id ? undefined : current));
    toast('Note archived', 'info', { label: 'Undo', run: () => void undo(result) });
  });
  const closeArchive = () => {
    archive(false);
    manage(false);
    mark([]);
  };
  const saved = list.filter((x) => x.archivedAt && inScope(x.repoId, scope));
  const active = new Map(list.filter((x) => !x.archivedAt).map((n) => [n.id, n]));
  const rows = query
    ? new Map((searchResult.data ?? []).filter((n) => !n.archivedAt).map((n) => [n.id, n]))
    : active;
  for (const [id, d] of all) {
    if (d.status === 'saved') continue;
    const { text, ...note } = d.note;
    const [first, preview] = text
      .trim()
      .split(/\n\s*/, 2)
      .map((line) => line.trimEnd());
    const summary = { ...note, title: first || 'Untitled', preview: preview ?? '' };
    active.set(id, summary);
    if (query) {
      if (text.toLowerCase().includes(query.toLowerCase())) rows.set(id, summary);
      else rows.delete(id);
    }
  }
  const scoped = [...active.values()].filter((x) => inScope(x.repoId, scope));
  const visible = [...rows.values()]
    .filter((x) => matches(x.tags, filter) && inScope(x.repoId, scope))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const newNote = () => {
    search('');
    // A new note starts unlinked, even while a repository filter is on.
    select({ id: crypto.randomUUID(), fresh: true, tag: filter });
  };
  // Only a growing counter opens a note; the latest `newNote` is read through a ref.
  const newNoteRef = useRef(newNote);
  newNoteRef.current = newNote;
  const requested = useRef(createRequest);
  useEffect(() => {
    const before = requested.current;
    requested.current = createRequest;
    if (createRequest > before) newNoteRef.current();
  }, [createRequest]);
  const toolbar = (
    <>
      <button type="button" className="btn ghost" onClick={() => archive(true)}>
        <Icon name="archive" />
        Archived · {saved.length}
      </button>
      <button type="button" className="btn pri" onClick={newNote}>
        <Icon name="plus" />
        New note
      </button>
    </>
  );
  const current = target && list.find((n) => n.id === target.id);
  const covered = phone && !target;
  useEffect(() => {
    if (covered) return;
    for (const [id, d] of all) {
      if (d.status === 'saved' && id !== target?.id) drafts.discard(id);
    }
  }, [all, drafts, target?.id, covered]);
  return (
    <div className={'plan-notes' + (phone ? ' mobile' : '')} data-editing={!!target}>
      {/* The phone has no archive: its header and create trigger belong to the workspace that mounts this. */}
      {!phone && actions && createPortal(toolbar, actions)}
      {(!phone || !target) && (
        <aside className="note-sidebar">
          <Filter value={filter} items={scoped} onChange={filterBy}>
            <input
              className="plan-input"
              type="search"
              aria-label="Search notes"
              placeholder="Search notes"
              maxLength={500}
              value={inputQuery}
              onChange={(e) => search(e.target.value)}
            />
          </Filter>
          <div className="note-list">
            {error || (query && searchResult.error) ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  void reload();
                  searchResult.reload();
                }}
              >
                Retry loading notes
              </button>
            ) : !loaded || (query && searchResult.loading) ? (
              <span role="status">Loading…</span>
            ) : !visible.length ? (
              <div className="plan-empty">
                {query || filter || scope !== undefined ? 'No matching notes' : 'No notes yet'}
              </div>
            ) : (
              visible.map((n) => (
                <div key={n.id} className={'note-row' + (target?.id === n.id ? ' selected' : '')}>
                  <button
                    type="button"
                    aria-current={target?.id === n.id}
                    className="note-link"
                    onClick={() => select({ id: n.id })}
                  >
                    <span className="plan-row">
                      <b className="ell grow">{n.title}</b>
                      <span className="xs t2">
                        {all.get(n.id)?.error
                          ? 'Unsaved'
                          : n.updatedAt
                            ? new Date(n.updatedAt).toLocaleDateString()
                            : ''}
                      </span>
                    </span>
                    {n.preview && <span className="ell t2">{n.preview}</span>}
                    <span className="plan-row">
                      <Tags tags={n.tags} />
                      <RepoChip repoId={n.repoId} />
                    </span>
                  </button>
                  <span className="note-actions">
                    <CopyButton label="Copy note" text={() => drafts.textForCopy(n)} />
                    {!phone && (
                      <IconButton
                        ghost
                        size="s"
                        icon="archive"
                        label={'Archive ' + n.title}
                        disabled={archiving}
                        onClick={() => archiveRow(n)}
                      />
                    )}
                  </span>
                </div>
              ))
            )}
          </div>
        </aside>
      )}
      {target ? (
        <NoteEditor
          key={target.id}
          target={target}
          exists={!!current && !current.archivedAt}
          close={close}
          phone={phone}
          scope={scope}
          onRevealAll={onRevealAll}
        />
      ) : (
        !phone && <div className="plan-empty grow">Select a note or create one.</div>
      )}
      {!phone && archived && (
        <Modal
          title={'Archived notes · ' + saved.length}
          className="plan-head"
          onClose={closeArchive}
          actions={
            !!saved.length && (
              <button
                type="button"
                className="btn ghost"
                aria-pressed={managing}
                onClick={() => {
                  manage(!managing);
                  mark([]);
                }}
              >
                {managing ? 'Done' : 'Manage'}
              </button>
            )
          }
          footer={
            managing && (
              <button
                type="button"
                className="btn danger"
                disabled={!marked.length}
                onClick={() => deleting(marked)}
              >
                Delete selected · {marked.length}
              </button>
            )
          }
        >
          <div className="plan-stack">
            {!saved.length
              ? 'No archived notes'
              : saved.map((n) => (
                  <div className="plan-row" key={n.id}>
                    {managing && (
                      <Checkbox
                        on={marked.includes(n)}
                        onChange={(on) => mark(on ? [...marked, n] : marked.filter((x) => x.id !== n.id))}
                        label={'Select ' + n.title}
                      />
                    )}
                    <span className="ell grow">{n.title}</span>
                    {managing ? null : (
                      <>
                        <button type="button" className="btn" disabled={busy} onClick={() => restore(n)}>
                          Restore
                        </button>
                        <CopyButton label="Copy note" text={() => drafts.textForCopy(n)} />
                      </>
                    )}
                  </div>
                ))}
          </div>
        </Modal>
      )}
      {!phone && remove && <DeleteItems notes items={remove} close={() => deleting(undefined)} />}
    </div>
  );
}

function download(note: PlanNote) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([note.text], { type: 'text/plain;charset=utf-8' }));
  link.download = 'Note-' + note.id + '.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
export function NoteEditor({
  target,
  exists,
  close,
  phone,
  scope,
  onRevealAll,
}: {
  target: Target;
  exists: boolean;
  close: () => void;
  phone: boolean;
  scope: string | undefined;
  onRevealAll?: () => void;
}) {
  const { api, toast, conn } = useApp();
  const { drafts, all } = useNoteDrafts();
  const { id } = target;
  const draft = all.get(id);
  const { data, error, reload } = useNote(!target.fresh || exists ? id : undefined);
  const input = useRef<HTMLTextAreaElement>(null);
  const active = useRef(true);
  const generation = useRef(0);
  const [tags, setTags] = useState<string>();
  const [placeholder] = useState(() => emptyNote(id, target.tag ? [target.tag] : []));
  const remote = data ?? (target.fresh && !exists ? placeholder : undefined);
  const note =
    draft && (draft.status !== 'saved' || draft.note.revision >= (remote?.revision ?? 0))
      ? draft.note
      : remote;
  const conflict = draft?.error instanceof ApiError && draft.error.code === 'conflict';
  useEffect(() => {
    active.current = true;
    if (target.fresh) input.current?.focus();
    const flush = () => void drafts.flush(id);
    const hidden = () => {
      if (document.hidden) flush();
    };
    document.addEventListener('visibilitychange', hidden, true);
    window.addEventListener('pagehide', flush, true);
    return () => {
      active.current = false;
      generation.current++;
      flush();
      document.removeEventListener('visibilitychange', hidden, true);
      window.removeEventListener('pagehide', flush, true);
    };
  }, [drafts, id, target.fresh]);
  // A save that lands outside the active filter asks the workspace to show everything, once per revision.
  const revealed = useRef(0);
  useEffect(() => {
    const done = draft?.status === 'saved' ? draft.note : undefined;
    if (!done || done.revision <= revealed.current) return;
    revealed.current = done.revision;
    if (!inScope(done.repoId, scope)) onRevealAll?.();
  }, [draft, scope, onRevealAll]);
  const [undo] = useAction(async (n: PlanNote) => {
    await api.call('plan.archiveNote', { ...version(n), archived: false });
    toast('Note restored');
  });
  const [archive, busy] = useAction(async (n: PlanNote) => {
    const request = generation.current;
    const result = await drafts.archive(id, n);
    if (!result) return;
    // Text typed while the archive was on its way keeps its draft; the note itself is gone.
    if (active.current && request === generation.current) {
      drafts.discard(id);
      close();
    }
    toast('Note archived', 'info', { label: 'Undo', run: () => undo(result) });
  });
  const [keep, copying] = useAction(async (n: PlanNote) => {
    const saved = await api.call('plan.saveNote', {
      id: crypto.randomUUID(),
      revision: 0,
      tags: n.tags,
      text: n.text,
      repoId: n.repoId ?? null,
    });
    if (!inScope(saved.repoId, scope)) onRevealAll?.();
    if (drafts.discardCopy(n) && active.current) close();
    toast('Saved a copy');
  });
  function edit(n: PlanNote) {
    generation.current++;
    drafts.edit(n);
  }
  const back = (
    <button type="button" className={'btn ghost ' + (phone ? '' : 'note-back')} onClick={close}>
      ‹ Notes
    </button>
  );
  if (!note || note.archivedAt || (!exists && draft?.status === 'saved' && !!data))
    return (
      <div className="plan-empty grow">
        {back}
        {error || note?.archivedAt ? 'Note unavailable' : 'Opening…'}
        {error && (
          <button type="button" className="btn" onClick={reload}>
            Retry
          </button>
        )}
      </div>
    );
  return (
    <div className="note-editor">
      <div className="plan-row note-head">
        {back}
        <span className="grow t2 sm" role="status">
          {conn !== 'open'
            ? 'Offline'
            : draft?.error
              ? 'Unsaved'
              : draft?.status === 'saving'
                ? 'Saving…'
                : draft?.status === 'pending'
                  ? 'Editing'
                  : note.revision
                    ? 'Saved'
                    : 'New note'}
        </span>
        <CopyButton label="Copy note" text={note.text} />
        <IconButton label="Export text" icon="download" ghost onClick={() => download(note)} />
        {!phone && (
          <IconButton
            label="Archive note"
            icon="archive"
            ghost
            disabled={busy || (!note.revision && !draft)}
            onClick={() => archive(note)}
          />
        )}
      </div>
      {draft?.error && (
        <div className="note-error" role="alert">
          {draft.error.message}
          {conflict && data && <pre>{data.text}</pre>}
          <div className="plan-row">
            {conflict ? (
              <>
                <button type="button" className="btn" disabled={copying} onClick={() => keep(note)}>
                  Keep both
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    drafts.discard(id);
                    setTags(undefined);
                    reload();
                  }}
                >
                  Reload
                </button>
              </>
            ) : (
              <button type="button" className="btn" onClick={() => drafts.flush(id, true)}>
                Retry
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(note.text);
                  toast('Copied');
                } catch {
                  input.current?.focus();
                  input.current?.select();
                }
              }}
            >
              Copy text
            </button>
          </div>
        </div>
      )}
      <textarea
        ref={input}
        aria-label="Note text"
        placeholder="Start writing…"
        maxLength={250000}
        value={note.text}
        onChange={(e) => edit({ ...note, text: e.target.value })}
        onBlur={() => drafts.flush(id)}
      />
      <RepoPicker
        value={note.repoId ?? ''}
        onChange={(repoId) => edit({ ...note, repoId: repoId || null })}
      />
      <input
        className="plan-input"
        aria-label="Note tags"
        placeholder="Add tags"
        value={tags ?? note.tags.join(' ')}
        onChange={(e) => {
          setTags(e.target.value);
          edit({ ...note, tags: tagList(e.target.value.split(/[ ,]+/)) });
        }}
        onBlur={() => {
          setTags(undefined);
          void drafts.flush(id);
        }}
      />
    </div>
  );
}
