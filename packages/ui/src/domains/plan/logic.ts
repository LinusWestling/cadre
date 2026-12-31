import type { EventMap, PlanChange, PlanLevel, PlanVersion } from '@aieditor/shared';
export function tagList(tags: string[]) {
  return [
    ...new Map(
      tags
        .map((t) => t.replace(/^#/, '').trim())
        .filter(Boolean)
        .map((t) => [t.toLowerCase(), t]),
    ).values(),
  ];
}
export function parseTodo(text: string, tags: string[]) {
  const found: string[] = [];
  const title = text
    .replace(/(^|\s)#([\p{L}_][\p{L}\p{M}\p{N}_-]*)(?=\s|$)/gu, (_token, space, tag) => {
      found.push(tag);
      return space;
    })
    .trim()
    .replace(/\s+/g, ' ');
  return { text: title, tags: tagList([...found, ...tags]) };
}
/**
 * The repository filter of a Plan view: `undefined` shows every item, `''` only unlinked ones, any other
 * value the items linked to that repository.
 */
export function inScope(repoId: string | null | undefined, scope: string | undefined) {
  return scope === undefined || (repoId ?? '') === scope;
}
export function matches(tags: string[], filter: string) {
  return !filter || tags.some((t) => t.toLowerCase() === filter.toLowerCase());
}
export function applyChange<T extends PlanVersion>(rows: T[], { removed, upsert }: PlanChange<T>) {
  const next = new Map(rows.map((row) => [row.id, row]));
  for (const id of removed) next.delete(id);
  for (const item of upsert) if ((next.get(item.id)?.revision ?? 0) < item.revision) next.set(item.id, item);
  return [...next.values()];
}
export function version({ id, revision }: PlanVersion) {
  return { id, revision };
}

export const ACCESS_LEVELS = [
  { value: 'none', label: 'None' },
  { value: 'read', label: 'Read only' },
  { value: 'admin', label: 'Admin' },
] as const satisfies readonly { value: PlanLevel; label: string }[];
/** To-do and Notes are global grants; Board is granted per repository. */
export const ACCESS_SCOPES = [
  { key: 'todos', label: 'To-do', icon: 'plan', scope: 'global' },
  { key: 'notes', label: 'Notes', icon: 'notes', scope: 'global' },
  { key: 'board', label: 'Board', icon: 'board', scope: 'repository' },
] as const;
export type AccessKey = (typeof ACCESS_SCOPES)[number]['key'];
export type AccessLevels = Record<AccessKey, PlanLevel>;
const levelLabel = (level: PlanLevel) => ACCESS_LEVELS.find((l) => l.value === level)?.label ?? level;
/** What saving would change, one line per grant, in the order the dialog lists them. */
export function accessChanges(before: AccessLevels, after: AccessLevels) {
  return ACCESS_SCOPES.filter(({ key }) => before[key] !== after[key]).map(({ key, label }) => ({
    key,
    label,
    from: before[key],
    to: after[key],
    text: `${label} · ${levelLabel(before[key])} → ${levelLabel(after[key])}`,
  }));
}

export function promotionCheckout(
  item: { checkout?: string; target?: string },
  choices: { id: string }[],
  current?: string,
) {
  const has = (id?: string) => !!id && choices.some((c) => c.id === id);
  return [item.checkout, item.target, current].find(has) ?? choices[0]?.id ?? '';
}

type DeleteRequest = EventMap['plan.deleteRequested'];
export function queueDelete(queue: DeleteRequest[], request: DeleteRequest) {
  if (
    queue.some(
      (item) =>
        item.section === request.section &&
        item.id === request.id &&
        item.repoId === request.repoId &&
        item.revision === request.revision &&
        item.policy === request.policy,
    )
  )
    return queue;
  return [...queue, request];
}

export function pollFrequency(minutes: number) {
  if (minutes === 60) return 'every hour';
  if (minutes === 1440) return 'every day';
  return minutes % 60 ? 'every ' + minutes + ' minutes' : 'every ' + minutes / 60 + ' hours';
}
