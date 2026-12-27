import type { PreviewItem } from '@aieditor/shared';
import type { Origin } from '../design/motion.ts';

/**
 * Desktop "Open this file in Preview" requests from anywhere (a `preview:` link in agent text).
 * The Preview tab may not be mounted yet, so the request waits here until it takes it.
 */
/** File-only session grants stay in memory and never register their directory as a workspace. */
export type PreviewSelection = PreviewItem & { chatUrl?: string; selection?: { from: number; name: string } };

type PreviewRequest = string | PreviewSelection;
/** Identity distinguishes two clicks on the same path, even across a repository switch. */
export type PreviewTicket = { target: PreviewRequest; origin: Origin | null | undefined };
let pending: PreviewTicket | null = null;
export function pendingPreview() {
  return pending;
}
export function previewOrigin() {
  return pending?.origin;
}
const subs = new Set<() => void>();

/** Links written as `[label](preview:docs/x.html)` or `[label](preview:/abs/path/x.html)`. */
export const PREVIEW_SCHEME = /^preview:/i;

/** Preview links are desktop-only; the phone renders their labels without opening a file. */
export const canOpenPreview = (role: 'desktop' | 'device' | null | undefined): boolean => role !== 'device';

/** The file path inside a `preview:` href: `preview:docs/x.html`, `preview:///abs/x.html`, `%20` decoded. */
export function previewPath(href: string): string {
  const raw = href
    .trim()
    .replace(PREVIEW_SCHEME, '')
    .replace(/^\/\/(?=\/)/, '');
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

let revision = 0;

/** Ignore a slow session file lookup after another link has been clicked. */
export function beginPreviewLookup() {
  const started = ++revision;
  pending = null;
  return () => revision === started;
}

export function requestPreview(target: PreviewRequest, from?: Origin | null): void {
  revision++;
  pending = { target: typeof target === 'string' ? previewPath(target) : target, origin: from };
  for (const f of subs) f();
}

/** Keep waiting, but for a better-known path (the absolute form once located); no subscribers are woken. */
export function replacePreview(p: string, expected = pending): PreviewTicket | null {
  if (!pending || pending !== expected) return null;
  pending = { ...pending, target: p };
  return pending;
}

/** Take the waiting request, if any. */
export function takePreview(expected = pending): PreviewRequest | null {
  if (!pending || pending !== expected) return null;
  const p = pending.target;
  pending = null;
  return p;
}

export function peekPreview(): PreviewRequest | null {
  return pending?.target ?? null;
}

export function onPreviewRequest(f: () => void): () => void {
  subs.add(f);
  return () => subs.delete(f);
}

/** Repo-relative form of a requested path: absolute paths inside the repo lose the repo prefix. */
export function repoRelative(p: string, repoPath: string | undefined): string {
  const clean = p.replace(/^\.\//, '');
  const root = repoPath?.replace(/[\\/]+$/, '');
  if (root && clean.startsWith(`${root}/`)) return clean.slice(root.length + 1);
  return clean;
}

export function dirOf(abs: string): string {
  return abs.slice(0, abs.lastIndexOf('/')) || '/';
}

/** What to do for a requested file that is not in the open repository's list. */
export type LocateStep =
  | { do: 'missing' }
  | { do: 'here' }
  | { do: 'switch-known'; repoId: string }
  | { do: 'open-folder'; folder: string };

/** Pure desktop decision on the daemon's `preview.locate` answer. */
export function locateStep(
  found: { abs: string; repoId: string | null } | null,
  currentRepoId: string | undefined,
): LocateStep {
  if (!found) return { do: 'missing' };
  if (found.repoId && found.repoId === currentRepoId) return { do: 'here' };
  if (found.repoId) return { do: 'switch-known', repoId: found.repoId };
  return { do: 'open-folder', folder: dirOf(found.abs) };
}
