import type { EventMap, PlanChange, PlanVersion } from '@aieditor/shared';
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
