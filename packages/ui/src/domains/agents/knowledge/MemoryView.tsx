import { MEMORY_TYPES, type MemoryEntry, type MemoryType, type RepoInfo } from '@aieditor/shared';
import { useState } from 'react';
import { Avatar } from '../../../design/Icon.tsx';
import { Disclosure, SettingsRow } from '../../../design/layout.tsx';
import { Modal } from '../../../design/Modal.tsx';
import { desktop } from '../../../state/desktop.ts';
import { Markdown } from '../../sessions/components/Markdown.tsx';
import { formatAgo } from '../../sessions/list.ts';
import { type MemoryDraft, useMemory } from './data.ts';
import { MemoryForm } from './MemoryForm.tsx';

const EMPTY_DRAFT: MemoryDraft = { type: 'feedback', name: '', description: '', body: '' };

/** One memory opened: its text, Edit, Add summary to AGENTS.md, and Forget (asks once more inline). */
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
      <div className="row wrap gap-1h">
        <button type="button" className="btn sm" onClick={onEdit}>
          Edit
        </button>
        <button type="button" className="btn sm ghost" onClick={onShare}>
          Add summary to AGENTS.md
        </button>
        <span className="sp" />
        {confirm ? (
          <>
            <span className="xs t3">Delete this memory permanently?</span>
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
export function MemoryView({ repo }: { repo: Pick<RepoInfo, 'id' | 'name'> }) {
  const mem = useMemory(repo.id);
  const memories = mem.list?.memories;
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState<MemoryType | 'all'>('all');
  const [selected, select] = useState<string>();
  const [editing, setEditing] = useState<MemoryDraft | null>(null);
  const [now] = useState(() => Date.now());
  const shown = (memories ?? []).filter((m) => filter === 'all' || m.type === filter);
  const current = memories?.find((m) => m.id === selected);
  const dir = mem.list?.dir;

  return (
    <div className="settings-surface">
      <Disclosure
        label={`Memory · ${repo.name}`}
        open={expanded}
        onToggle={() => setExpanded(!expanded)}
        keepMounted
      >
        <div className="stack gap-2" data-testid="kn-memory">
          <div className="row wrap gap-2">
            <label className="row grow">
              <select
                className="in"
                aria-label="Filter memory"
                value={filter}
                onChange={(e) => setFilter(e.currentTarget.value as MemoryType | 'all')}
              >
                <option value="all">All types</option>
                {MEMORY_TYPES.map((type) => (
                  <option value={type} key={type}>
                    {type[0]?.toUpperCase()}
                    {type.slice(1)}
                  </option>
                ))}
              </select>
            </label>
            {!editing && (
              <button
                type="button"
                className="btn sm"
                onClick={() => setEditing((current) => current ?? { ...EMPTY_DRAFT })}
                data-testid="kn-memory-add"
              >
                Add memory
              </button>
            )}
            {dir && desktop?.revealPath && (
              <button type="button" className="btn sm ghost" onClick={() => void desktop?.revealPath?.(dir)}>
                Show folder
              </button>
            )}
          </div>
          {editing && (
            <MemoryForm
              key={editing.id ?? 'new'}
              draft={editing}
              onSave={async (draft) => {
                if (await mem.save(draft)) setEditing((current) => (current === editing ? null : current));
              }}
              onCancel={() => setEditing(null)}
            />
          )}
          {mem.error && (
            <div role="alert" className="warn-t sm">
              {mem.error.message}
            </div>
          )}
          {!memories && !mem.error && (
            <div className="sm t2" role="status">
              Loading memory
            </div>
          )}
          {memories && !shown.length && !editing && (
            <div className="sm t2">{filter === 'all' ? 'No memories' : 'No matching memories'}</div>
          )}
          {shown.map((m) => (
            <SettingsRow
              key={m.id}
              label={<bdi>{m.name}</bdi>}
              hint={`${m.type[0]?.toUpperCase()}${m.type.slice(1)} · ${formatAgo(m.updatedAt, now)}`}
              icon={<Avatar provider={m.provider} size="s" />}
            >
              <button
                type="button"
                className="btn sm"
                aria-label={`View ${m.name}`}
                disabled={!!editing}
                onClick={() => select(m.id)}
                data-testid="kn-memory-row"
              >
                View
              </button>
            </SettingsRow>
          ))}
        </div>
      </Disclosure>
      {current && (
        <Modal origin={null} title={current.name} onClose={() => select(undefined)} closeButton>
          <MemoryBody
            m={current}
            onEdit={() => {
              const { id, type, name, description, body } = current;
              setEditing((editing) => editing ?? { id, type, name, description, body });
              select(undefined);
            }}
            onShare={() => void mem.share(current)}
            onForget={() => void mem.forget(current)}
          />
        </Modal>
      )}
    </div>
  );
}
