import type { DiscoveredRepo, RecentRepo, RepoInfo } from '@aieditor/shared';
import { samePath } from '../../state/checkout.ts';

export type ProjectRow = Omit<DiscoveredRepo, 'branch'> & { branch?: string | null; inspected?: true };

export function mergeProjects(rows: readonly ProjectRow[], incoming: readonly ProjectRow[]) {
  const next = [...rows];
  for (const row of incoming) {
    const index = next.findIndex(({ path }) => samePath(path, row.path));
    if (index < 0) next.push(row);
    else {
      const current = next[index];
      if (!current?.inspected || row.inspected)
        next[index] = { ...current, ...row, path: current?.path ?? row.path };
    }
  }
  return next;
}

export function selectProject(picked: readonly string[], path: string, toggle: boolean) {
  const existing = picked.find((item) => samePath(path, item));
  if (existing === undefined) return [...picked, path];
  return toggle ? picked.filter((item) => item !== existing) : picked;
}

export function addBrowsedProject(rows: readonly ProjectRow[], row: ProjectRow) {
  const existing = rows.find((item) => samePath(item.path, row.path));
  return existing
    ? { rows: mergeProjects(rows, [row]), path: existing.path }
    : { rows: [row, ...rows], path: row.path };
}

export function inspectedProject(info: RepoInfo): ProjectRow {
  const branch = info.kind === 'repo' ? info.head.branch : null;
  return { path: info.path, name: info.name, branch, inspected: true };
}

export function duplicateProjectNames(rows: readonly ProjectRow[]) {
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of rows) {
    const key = name.toLowerCase();
    if (names.has(key)) duplicates.add(key);
    names.add(key);
  }
  return duplicates;
}

export function projectBranchLabel({ branch, dirty }: ProjectRow): string | undefined {
  if (!branch) return;
  return dirty === undefined ? branch : `${branch} · ${dirty ? `${dirty} changed` : 'clean'}`;
}

export type ProjectBatch = {
  opened: ReadonlyMap<string, RepoInfo>;
  failures: ReadonlyMap<string, string>;
  active?: RepoInfo | undefined;
};

/** Keep successful receipts between attempts. Forget only our additions and only after all opens succeed. */
export async function openProjects(
  paths: readonly string[],
  previous: ReadonlyMap<string, RepoInfo>,
  known: readonly RecentRepo[],
  rpc: { open: (path: string) => Promise<RepoInfo>; forget: (repoId: string) => Promise<unknown> },
): Promise<ProjectBatch> {
  const opened = new Map(previous);
  const failures = new Map<string, string>();
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

  for (const path of paths) {
    if (opened.has(path)) continue;
    try {
      opened.set(path, await rpc.open(path));
    } catch (error) {
      failures.set(path, message(error));
    }
  }

  if (!failures.size) {
    const retained = new Set(paths.map((path) => opened.get(path)?.id));
    const earlier = new Set(known.map(({ id }) => id));
    for (const [path, info] of opened) {
      if (paths.includes(path)) continue;
      try {
        if (!earlier.has(info.id) && !retained.has(info.id)) await rpc.forget(info.id);
        opened.delete(path);
      } catch (error) {
        failures.set(path, message(error));
      }
    }
  }

  const first = paths[0];
  return { opened, failures, active: !failures.size && first !== undefined ? opened.get(first) : undefined };
}
