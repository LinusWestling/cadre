import { MEMORY_TYPES } from '@aieditor/shared';
import { useRef, useState } from 'react';
import { TextArea } from '../../TextArea.tsx';
import type { MemoryDraft } from './data.ts';

/** Add or edit one memory: name, type, a one-line description and the body. */
export function MemoryForm({
  draft,
  onSave,
  onCancel,
}: {
  draft: MemoryDraft;
  onSave: (d: MemoryDraft) => Promise<void>;
  onCancel: () => void;
}) {
  const [d, setD] = useState(draft);
  const [saving, setSaving] = useState(false);
  const submitted = useRef(false);
  const set = (k: keyof MemoryDraft) => (e: { currentTarget: { value: string } }) =>
    setD({ ...d, [k]: e.currentTarget.value });
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (submitted.current || !d.name.trim()) return;
        submitted.current = true;
        setSaving(true);
        try {
          await onSave(d);
        } finally {
          submitted.current = false;
          setSaving(false);
        }
      }}
      data-testid="kn-memory-form"
    >
      <fieldset className="kn-form" disabled={saving} aria-busy={saving}>
        <div className="row gap-1h">
          <label className="in grow">
            <input
              value={d.name}
              onChange={set('name')}
              placeholder="Name"
              aria-label="Name"
              className="grow"
            />
          </label>
          <select className="in" value={d.type} onChange={set('type')} aria-label="Type">
            {MEMORY_TYPES.map((t) => (
              <option key={t} value={t}>
                {t[0]?.toUpperCase()}
                {t.slice(1)}
              </option>
            ))}
          </select>
        </div>
        <label className="in">
          <input
            value={d.description}
            onChange={set('description')}
            placeholder="Description"
            aria-label="Description"
            className="grow"
          />
        </label>
        <TextArea
          className="in kn-ta"
          value={d.body}
          onChange={set('body')}
          placeholder="Memory"
          aria-label="Memory"
          rows={4}
        />
        <div className="row gap-1h kn-end">
          <button type="button" className="btn sm ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn sm pri" disabled={!d.name.trim()}>
            Save
          </button>
        </div>
      </fieldset>
    </form>
  );
}
