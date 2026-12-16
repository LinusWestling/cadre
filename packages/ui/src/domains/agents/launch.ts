import type { ModelOption } from '@aieditor/shared';

/**
 * Model options for the picker: what the backend lists, the default (empty id) first. A saved default the
 * backend did not list stays selectable, so the computer's setting is never silently dropped.
 */
export function modelChoices(
  listed: ModelOption[] | null | undefined,
  selected: string,
): Array<{ id: string; label: string }> {
  const out = [
    { id: '', label: 'CLI default' },
    ...(listed ?? []).map((m) => ({ id: m.id, label: m.label })),
  ];
  if (selected && !out.some((o) => o.id === selected)) out.push({ id: selected, label: selected });
  return out;
}
