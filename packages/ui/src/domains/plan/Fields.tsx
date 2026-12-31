import type { PlanVersion } from '@aieditor/shared';
import { type FocusEvent, type ReactNode, useId, useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useEscape } from '../../design/hooks/useEscape.ts';
import { Icon } from '../../design/Icon.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useApp } from '../../state/app.tsx';
import { tagList, version } from './logic.ts';
import './fields.css';
import './link.css';

export function Filter({
  children,
  items,
  value,
  onChange,
}: {
  children: ReactNode;
  items: readonly { tags: string[] }[];
  value: string;
  onChange: (tag: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const options = useRef<HTMLFieldSetElement>(null);
  const leave = ({ relatedTarget }: FocusEvent) => {
    if (relatedTarget && relatedTarget !== trigger.current && !options.current?.contains(relatedTarget))
      setOpen(false);
  };
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  useEscape(close, open);
  const counts = new Map<string, number>();
  if (open) {
    for (const item of items) {
      for (const tag of tagList(item.tags)) {
        const key = tag.toLowerCase();
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }
  const label = (tag: string) => (tag ? '#' + tag : 'All tags');
  return (
    <>
      <div className="plan-row">
        {children}
        <button
          type="button"
          className="plan-select"
          ref={trigger}
          aria-label={`Filter by tag, ${label(value)}`}
          aria-expanded={open}
          aria-controls={id}
          onBlur={leave}
          onClick={() => setOpen(!open)}
        >
          <span className="ell">{label(value)}</span>
        </button>
      </div>
      <fieldset
        ref={options}
        onBlur={leave}
        hidden={!open}
        className="plan-options"
        id={id}
        aria-label="Tags"
      >
        {open &&
          ['', ...tagList([...items.flatMap((item) => item.tags), value]).sort()].map((tag) => (
            <button
              type="button"
              key={tag}
              aria-pressed={value.toLowerCase() === tag.toLowerCase()}
              onClick={() => {
                onChange(tag);
                close();
              }}
            >
              <span className="ell grow">{label(tag)}</span>
              {value.toLowerCase() === tag.toLowerCase() && <Icon name="check" size="s" />}
              {tag ? (counts.get(tag.toLowerCase()) ?? 0) : items.length}
            </button>
          ))}
      </fieldset>
    </>
  );
}
/** The repository an item is linked to, in the one display name; nothing when it is personal or unknown. */
export function RepoChip({ repoId }: { repoId?: string | null }) {
  const { repos, labelOf } = useApp();
  const repo = repoId ? repos.find((r) => r.id === repoId) : undefined;
  if (!repo) return null;
  return (
    <span className="plan-repo t2 xs">
      <Icon name="folder" size="s" />
      <span className="ell">{labelOf(repo)}</span>
    </span>
  );
}
export function Tags({ tags }: { tags: string[] }) {
  return (
    <span className="plan-tags">
      {tags.map((t) => (
        <span className="ell" key={t}>
          #{t}
        </span>
      ))}
    </span>
  );
}
export function DeleteItems({
  items,
  notes = false,
  close,
}: {
  items: (PlanVersion & { title?: string; text?: string })[];
  notes?: boolean;
  close: () => void;
}) {
  const { api, toast } = useApp();
  const [remove, busy] = useAction(async () => {
    await api.call(notes ? 'plan.deleteNotes' : 'plan.deleteTodos', {
      confirm: true,
      items: items.map(version),
    });
    toast(items.length === 1 ? 'Deleted' : `Deleted ${items.length} items`);
    close();
  });
  const what =
    items.length === 1
      ? '“' + (items[0]?.title ?? items[0]?.text) + '”'
      : items.length + (notes ? ' archived notes' : ' completed to-dos');
  return (
    <ConfirmModal
      title="Delete permanently?"
      body={<>Delete {what}? This can’t be undone.</>}
      danger
      confirmLabel="Delete"
      busy={busy}
      onConfirm={() => remove()}
      onCancel={() => {
        if (!busy) close();
      }}
    />
  );
}
