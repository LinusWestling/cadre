/**
 * One name for a workspace everywhere it is shown (top-bar pill, switcher, sidebar group headings, folder review,
 * phone): its folder name, or "parent/name" when that alone would be ambiguous: the name is a generic one
 * ("app", "src", "web" ...) or another known workspace has the same name.
 */
export interface Labelled {
  id?: string | undefined;
  path: string;
  name?: string | undefined;
}

const GENERIC = new Set(['app', 'src', 'web', 'client', 'server', 'packages', 'frontend', 'backend']);

const parts = (p: string) => p.split(/[\\/]+/).filter(Boolean);
const baseOf = (r: Labelled) => r.name || parts(r.path).at(-1) || r.path;

export function repoLabel(repo: Labelled, all: readonly Labelled[] = []): string {
  const base = baseOf(repo);
  const segs = parts(repo.path);
  const parent = segs.length > 1 ? segs.at(-2) : undefined;
  const clash = all.some(
    (o) =>
      (repo.id && o.id ? o.id !== repo.id : o.path !== repo.path) &&
      baseOf(o).toLowerCase() === base.toLowerCase(),
  );
  if (parent && (clash || GENERIC.has(base.toLowerCase()))) return `${parent}/${base}`;
  return base;
}

/** The projects to choose from, A to Z by the name shown; the ones removed from the list are left out. */
export function listedRepos<R extends Labelled & { hidden?: boolean }>(repos: readonly R[]): R[] {
  const name = new Map(repos.map((r) => [r, repoLabel(r, repos)]));
  return repos
    .filter((r) => !r.hidden)
    .sort((a, b) =>
      (name.get(a) ?? '').localeCompare(name.get(b) ?? '', undefined, { sensitivity: 'base', numeric: true }),
    );
}
