import { type InstructionFileInfo, MEMORY_TYPES, type MemoryEntry, type MemoryType } from '@aieditor/shared';
import { useState } from 'react';
import { Avatar, Icon } from '../../../design/Icon.tsx';
import { Disclosure } from '../../../design/layout.tsx';
import { Modal } from '../../../design/Modal.tsx';
import { useApp } from '../../../state/app.tsx';
import { desktop } from '../../../state/desktop.ts';
import { Markdown } from '../../sessions/components/Markdown.tsx';
import { formatAgo } from '../../sessions/list.ts';
import { type MemoryDraft, useInstructions, useMemory } from './data.ts';
import { MemoryForm } from './MemoryForm.tsx';

const INSTR_STATE: Record<InstructionFileInfo['state'], { text: string; warn?: boolean }> = {
  canonical: { text: 'shared by all agents' },
  imports: { text: 'imports AGENTS.md' },
  'own-text': { text: 'doesn’t import AGENTS.md', warn: true },
  missing: { text: 'missing', warn: true },
};

const EMPTY_DRAFT: MemoryDraft = { type: 'feedback', name: '', description: '', body: '' };

/** AGENTS.md and each CLI's file: whether it shares AGENTS.md, with the fix shown before it is applied. */
export function InstructionsView() {
  const { repo } = useApp();
  const { files, fix, busy, error } = useInstructions(repo?.id);
  const [preview, setPreview] = useState<InstructionFileInfo | null>(null);
  return (
    <div className="card pad stack gap-2">
      <b className="sm">Instructions</b>
      {!repo && <div className="t3 sm">Open a repository to see its instruction files.</div>}
      {repo && !files && !error && <div className="t3 sm">Loading instruction files…</div>}
      {error && <div className="note-k">{error.message}</div>}
      {files?.map((f) => {
        const st = INSTR_STATE[f.state];
        const canFix = !!f.fix && f.file !== 'AGENTS.md';
        return (
          <div key={f.file} className="stack gap-1">
            <div className="kn-line" data-testid="kn-instr-row">
              <span className="mono sm">{f.file}</span>
              <span className={`xs grow ${st.warn ? 'warn-t' : 't3'}`}>{st.text}</span>
              {canFix && (
                <button type="button" className="btn sm ghost" onClick={() => setPreview(f)}>
                  Preview change…
                </button>
              )}
              {f.exists && repo && desktop?.openPath && (
                <button
                  type="button"
                  className="btn icon sm ghost"
                  aria-label={`Open ${f.file}`}
                  onClick={() => void desktop?.openPath?.(`${repo.path}/${f.file}`)}
                >
                  <Icon name="ext" size="s" />
                </button>
              )}
            </div>
          </div>
        );
      })}
      {preview && (
        <Modal
          title={`Change ${preview.file}`}
          onClose={() => setPreview(null)}
          testId="instr-preview"
          footer={
            <>
              <button type="button" className="btn" onClick={() => setPreview(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn pri"
                disabled={busy}
                onClick={async () => {
                  if (await fix(preview)) setPreview(null);
                }}
              >
                Apply
              </button>
            </>
          }
        >
          <pre className="kn-diff mono">{preview.fix}</pre>
        </Modal>
      )}
    </div>
  );
}

/** One memory opened: its text, Edit, Share with all agents, and Forget (asks once more inline). */
function MemoryBody({
  m,
  onEdit,
  onShare,
  onForget,
}: {
  m: MemoryEntry;
  onEdit: () => void;
  onShare: () => void;
  onForget: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      {m.description && <div className="xs t2">{m.description}</div>}
      <div className="kn-body sm">
        <Markdown text={m.body} />
      </div>
      <div className="row gap-1h">
        <button type="button" className="btn sm" onClick={onEdit}>
          <Icon name="edit" size="s" />
          Edit
        </button>
        <button
          type="button"
          className="btn sm ghost"
          title="Copies it into AGENTS.md, which Codex, Gemini, Kimi and MiniMax read too"
          onClick={onShare}
        >
          Share with all agents
        </button>
        <span className="sp" />
        {confirm ? (
          <>
            <span className="xs t3">Delete for good?</span>
            <button type="button" className="btn sm ghost" onClick={() => setConfirm(false)}>
              Keep
            </button>
            <button
              type="button"
              className="btn sm danger"
              onClick={() => {
                setConfirm(false);
                onForget();
              }}
              data-testid="kn-memory-forget-yes"
            >
              Forget
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn sm ghost bad-t"
            onClick={() => setConfirm(true)}
            data-testid="kn-memory-forget"
          >
            Forget
          </button>
        )}
      </div>
    </>
  );
}

/** Repository memory with type filters and editing. */
export function MemoryView() {
  const { repo } = useApp();
  const mem = useMemory(repo?.id);
  const memories = mem.list?.memories;
  const [filter, setFilter] = useState<MemoryType | 'all'>('all');
  const [open, setOpen] = useState('');
  const [editing, setEditing] = useState<MemoryDraft | null>(null);
  const [now] = useState(() => Date.now());
  const shown = (memories ?? []).filter((m) => filter === 'all' || m.type === filter);
  const dir = mem.list?.dir;
  const save = async (d: MemoryDraft) => {
    if (await mem.save(d)) setEditing(null);
  };
  const form = (draft: MemoryDraft) => (
    <MemoryForm
      key={draft.id ?? 'new'}
      draft={draft}
      onSave={(d) => void save(d)}
      onCancel={() => setEditing(null)}
    />
  );

  return (
    <div className="card pad stack gap-2" data-testid="kn-memory">
      <div className="row">
        <b className="sm grow">Repository memory</b>
        {repo && !editing && (
          <button
            type="button"
            className="btn sm"
            onClick={() => setEditing(EMPTY_DRAFT)}
            data-testid="kn-memory-add"
          >
            <Icon name="plus" size="s" /> Add memory
          </button>
        )}
      </div>
      {!repo ? (
        <div className="acct-sec t3 sm">Open a repository to see what agents have saved.</div>
      ) : (
        <>
          <div className="stack gap-2">
            <label className="row">
              <span className="sm grow">Filter memory</span>
              <select
                className="in"
                value={filter}
                onChange={(e) => setFilter(e.currentTarget.value as MemoryType | 'all')}
              >
                <option value="all">All types</option>
                {MEMORY_TYPES.map((type) => (
                  <option value={type} key={type}>
                    {type}
                  </option>
                ))}
              </select>
            </label>
            {editing && !editing.id && form(editing)}
            {mem.error && <div className="warn-t sm">{mem.error.message}</div>}
            {memories && !memories.length && !editing && (
              <div className="t3 sm">No memories for this repository yet. Agents add them as they learn.</div>
            )}
            {!memories && !mem.error && <div className="t3 sm">Loading memory…</div>}
            {memories?.length && !shown.length ? (
              <div className="t3 sm">No memories of this type.</div>
            ) : null}
            {shown.map((m) =>
              editing?.id === m.id ? (
                form(editing)
              ) : (
                <Disclosure
                  key={m.id}
                  label={
                    <span className="row min0">
                      <Avatar provider={m.provider} size="s" />
                      <span className="ell grow">{m.name}</span>
                    </span>
                  }
                  meta={
                    <span className="mono">
                      {m.type} · {formatAgo(m.updatedAt, now)}
                    </span>
                  }
                  open={open === m.id}
                  onToggle={() => setOpen(open === m.id ? '' : m.id)}
                  testId="kn-memory-row"
                >
                  <MemoryBody
                    m={m}
                    onEdit={() =>
                      setEditing({
                        id: m.id,
                        type: m.type,
                        name: m.name,
                        description: m.description,
                        body: m.body,
                      })
                    }
                    onShare={() => void mem.share(m)}
                    onForget={() => void mem.forget(m)}
                  />
                </Disclosure>
              ),
            )}
          </div>
          <div className="row wrap gap-2">
            <span className="t3 xs grow">
              Instructions and memory are kept: they are never part of the 30-day cleanup.
            </span>
            {dir && desktop?.revealPath && (
              <button type="button" className="btn sm ghost" onClick={() => void desktop?.revealPath?.(dir)}>
                Show folder
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
