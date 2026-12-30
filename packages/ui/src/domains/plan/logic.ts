import type { PlanChange, PlanVersion } from '@aieditor/shared';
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
