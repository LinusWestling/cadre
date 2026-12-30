import type { PlanVersion } from '@aieditor/shared';
import { useAction } from '../../api/action.ts';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useApp } from '../../state/app.tsx';
import { tagList, version } from './logic.ts';
import './fields.css';

export function Filter({
  tags,
  value,
  onChange,
}: {
  tags: string[];
  value: string;
  onChange: (tag: string) => void;
}) {
  return (
    <select
      className="plan-select"
      aria-label="Filter by tag"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">All tags</option>
      {tagList([...tags, value])
        .sort()
        .map((t) => (
          <option key={t} value={t}>
            #{t}
          </option>
        ))}
    </select>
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
