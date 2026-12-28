import type { ReviewOpen } from '../../state/reviewLink.ts';
import type { ChangedFile } from './changes.ts';
import { stagedPaths } from './changes.ts';

/** Which diff of a file is shown: the working tree, the index, or everything since the base branch. */
export type Side = 'staged' | 'unstaged' | 'base';
export interface Selection {
  path: string;
  side: Side;
}
/** What the file column lists. */
export type Sidebar = 'changes' | 'base' | 'files';

/** A row of the file column in the order J/K walk it. */
export interface ReviewItem {
  path: string;
  side: Side;
  letter: string;
  cls: string;
}

const at = (items: readonly ReviewItem[], sel: Selection | null) =>
  items.findIndex((x) => x.path === sel?.path);

/** J / K: the file `delta` rows away, stopping at the ends; the first file when nothing is selected. */
export function step(items: readonly ReviewItem[], sel: Selection | null, delta: number): Selection | null {
  if (items.length === 0) return null;
  const i = at(items, sel);
  const n = items[Math.min(items.length - 1, Math.max(0, i < 0 ? 0 : i + delta))];
  return n ? { path: n.path, side: n.side } : null;
}

/**
 * Keep a valid selection after the list changed: the same object while it still shows something, the same
 * file on its other side after staging, else the first file; null when the list is empty. The file
 * browser keeps whatever it has.
 */
export function keepSelection(
  items: readonly ReviewItem[],
  sel: Selection | null,
  sidebar: Sidebar,
  changeByPath: ReadonlyMap<string, ChangedFile>,
): Selection | null {
  if (sidebar === 'files') return sel;
  if (items.length === 0) return null;
  if (sel && sidebar === 'changes' && sel.side !== 'base' && changeByPath.get(sel.path)?.[sel.side])
    return sel;
  if (sel && sidebar === 'base' && sel.side === 'base' && items.some((x) => x.path === sel.path)) return sel;
  const pick = (sel && items.find((x) => x.path === sel.path)) ?? items[0];
  return pick ? { path: pick.path, side: pick.side } : sel;
}

/** S / Space on the selected change: what to stage or unstage, and where the selection goes once it worked. */
export function stageStep(
  items: readonly ReviewItem[],
  sel: Selection | null,
  changeByPath: ReadonlyMap<string, ChangedFile>,
): { action: 'stage' | 'unstage'; paths: string[]; next: Selection | null } | null {
  if (!sel || sel.side === 'base') return null;
  const side = sel.side;
  const item = changeByPath.get(sel.path);
  if (!item?.[side]) return null;
  const same = items.filter((x) => changeByPath.get(x.path)?.[side]);
  const i = same.findIndex((x) => x.path === sel.path);
  const n = same[i + 1] ?? same[i - 1];
  return side === 'unstaged'
    ? { action: 'stage', paths: [sel.path], next: n ? { path: n.path, side } : null }
    : { action: 'unstage', paths: stagedPaths(item.entry), next: n ? { path: n.path, side } : null };
}

/** "Open in review" from another tab: the first requested file on the requested side, else on the side it has. */
export function requested(
  want: { paths: string[]; side: 'staged' | 'unstaged' },
  changeByPath: ReadonlyMap<string, ChangedFile>,
): Selection | null {
  const files = want.paths.flatMap((p) => {
    const item = changeByPath.get(p);
    return item ? [item] : [];
  });
  const match = files.find((item) => item[want.side]);
  if (match) return { path: match.path, side: want.side };
  const first = files[0];
  return first ? { path: first.path, side: first.side } : null;
}

/**
 * "Open in review" step by step. The files are normally uncommitted changes; when none of them is (the agent has
 * committed its work) they are shown against `base`, the branch the session's copy was made from.
 */
export function filesStep(
  want: { paths: string[]; side: 'staged' | 'unstaged' },
  o: {
    /** The status of the checkout that is shown has been read. */
    ready: boolean;
    sidebar: Sidebar;
    changeByPath: ReadonlyMap<string, ChangedFile>;
    base: string | undefined;
    /** Files that differ from the base; undefined until compared. */
    baseFiles: readonly { path: string }[] | undefined;
  },
): { do: 'wait' } | { do: 'list'; sidebar: 'changes' | 'base' } | { do: 'pick'; sel: Selection | null } {
  if (!o.ready) return { do: 'wait' };
  const changed = requested(want, o.changeByPath);
  if (changed || !o.base)
    return o.sidebar === 'changes' ? { do: 'pick', sel: changed } : { do: 'list', sidebar: 'changes' };
  if (o.sidebar !== 'base') return { do: 'list', sidebar: 'base' };
  if (!o.baseFiles) return { do: 'wait' };
  return { do: 'pick', sel: requestedBase(want.paths, o.baseFiles) };
}

/** The first patch read and the eventual selection must respect the same request order. */
export function requestedBase(paths: string[], files: readonly { path: string }[]): Selection | null {
  const available = new Set(files.map((file) => file.path));
  const path = paths.find((p) => available.has(p));
  return path ? { path, side: 'base' } : null;
}

/**
 * What to do with an open request from another tab now: compare with a base once Code review shows the
 * requested repo and branch ("wait" while the repo switch has not landed), or pick requested files.
 */
export function openStep(
  want: ReviewOpen,
  repoId: string | undefined,
  branch: string | null,
): 'wait' | 'base' | 'files' {
  if (!('base' in want)) return 'files';
  return want.repoId === repoId && want.branch === branch ? 'base' : 'wait';
}
