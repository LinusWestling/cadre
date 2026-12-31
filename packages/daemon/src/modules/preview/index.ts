import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { type PreviewItem, REPO_CONFIG_DIR, type SessionSummary, type ToolCall } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import { nearbyFile, sensitivePath } from '../../core/linkedFiles.ts';
import { isSkippedDir, isWithin, resolveInside, resolveOutsideGit } from '../../core/paths.ts';
import type { Router } from '../../core/router.ts';
import { Signer } from '../../core/signing.ts';
import { git } from '../git/runner.ts';
import { commandOutputs } from './commandOutputs.ts';
import { createFilesRoute, signedFileUrl } from './files.ts';
import { isPreviewable, kindOf, linkedKind } from './kinds.ts';
import { PageServer } from './pages.ts';

export { linkedKind };

const MAX_OUTPUTS = 200;
const MAX_FILES = 3000;

interface StoredOutput {
  repoId: string;
  path: string;
  sessionId: string;
  at: number;
}

/**
 * Preview tab backend (D11): the file list, the agent-outputs feed and signed file URLs.
 * Files are served by `files.ts` from /api/files/ with a sandboxing CSP; HTML and SVG are never
 * executed on the app origin. An HTML page runs on the isolated origin of `pages.ts`.
 */
export function registerPreview(
  router: Router,
  ctx: DaemonContext,
  opts: { chatFile?: (link: string) => Promise<string | null> } = {},
): void {
  const signer = new Signer();
  const store = path.join(ctx.config.dataDir, 'preview-outputs.json');
  let outputs: StoredOutput[] = [];
  const loaded = readJson<StoredOutput[]>(store, []).then(
    (o) => {
      outputs = Array.isArray(o) ? o.filter((entry) => !ctx.sessions.get(entry.sessionId)?.archived) : [];
      if (Array.isArray(o) && outputs.length !== o.length)
        return writeJson(store, outputs).catch(() => undefined);
    },
    () => undefined,
  );
  ctx.httpRoutes.push(createFilesRoute(signer, ctx.repos));
  const pages = new PageServer((pageId, files) => ctx.bus.emit('preview.missing', { pageId, files }));
  ctx.onStop.push(() => pages.stop());

  const item = async (repoRoot: string, o: StoredOutput): Promise<PreviewItem | null> => {
    const abs = await resolveInside(repoRoot, o.path).catch(() => null);
    const st = abs ? await stat(abs).catch(() => null) : null;
    if (!st?.isFile()) return null;
    return {
      id: `${o.repoId}:${o.path}`,
      repoId: o.repoId,
      path: o.path,
      kind: kindOf(o.path),
      size: st.size,
      mtimeMs: o.at,
      fileMtimeMs: st.mtimeMs,
      sessionId: o.sessionId,
      origin: 'agent-output',
    };
  };

  /**
   * Which repo does an agent-written path belong to? Paths are relative to the session's own checkout,
   * so they resolve against that session's repo; absolute paths go by prefix over the known repos.
   */
  const worktrees = new Map<string, ReturnType<typeof ctx.repos.track>>();
  const repoFor = async (
    p: string,
    sessionId: string,
  ): Promise<{ id: string; rel: string; root: string } | null> => {
    const recent = ctx.repos.recent();
    const s = ctx.sessions.get(sessionId);
    const own = s ? recent.find((r) => r.id === s.repoId) : undefined;
    const abs = path.isAbsolute(p) ? p : own && s ? path.resolve(s.worktreePath || own.path, p) : null;
    if (!abs) return null;
    const inside = (root: string) => abs === root || abs.startsWith(root + path.sep);
    // A session in a worktree of its own: the file is in that checkout, which Preview shows with the session.
    if (own && s?.worktreePath && s.worktreePath !== own.path && inside(s.worktreePath)) {
      const pending = worktrees.get(s.worktreePath) ?? ctx.repos.track(s.worktreePath);
      worktrees.set(s.worktreePath, pending);
      const wt = await pending.catch(() => {
        worktrees.delete(s.worktreePath);
        return null;
      });
      if (wt?.path === s.worktreePath) return { id: wt.id, rel: path.relative(wt.path, abs), root: wt.path };
    }
    // The session's repo first, then the most specific known repo that holds the file.
    const hit = [...(own ? [own] : []), ...[...recent].sort((a, b) => b.path.length - a.path.length)].find(
      (r) => inside(r.path),
    );
    return hit ? { id: hit.id, rel: path.relative(hit.path, abs), root: hit.path } : null;
  };

  const revisions = new Map<string, number>();
  const writes = new Set<Promise<void>>();
  const run = (work: Promise<void>) => {
    writes.add(work);
    void work.then(
      () => writes.delete(work),
      (error) => {
        writes.delete(work);
        ctx.log.warn('preview: output update failed', { error: String(error) });
      },
    );
  };
  const scanner = commandOutputs(recordOutputs, (error) =>
    ctx.log.warn('preview: command scan failed', { error: String(error) }),
  );
  const off = ctx.bus.onAny((topic, data) => {
    const archived = topic === 'session.updated' && (data as SessionSummary).archived;
    if (archived || topic === 'session.removed') {
      const sessionId = archived ? (data as SessionSummary).id : (data as { sessionId: string }).sessionId;
      revisions.set(sessionId, (revisions.get(sessionId) ?? 0) + 1);
      scanner.forget(sessionId);
      run(forgetSession(sessionId));
    }
    if (topic !== 'toolcall.updated') return;
    const tc = data as ToolCall;
    const session = ctx.sessions.get(tc.sessionId);
    if (!session || session.archived) return;
    if (tc.status === 'completed' && tc.changes?.length) {
      const endedAt = Date.parse(tc.endedAt ?? '');
      const at = Number.isFinite(endedAt) ? endedAt : Date.now();
      run(recordOutputs(tc.changes.map((change) => ({ path: change.path, sessionId: tc.sessionId, at }))));
    }
    if (tc.kind === 'execute' && session.worktreePath) {
      const repo = ctx.repos.recent().find((r) => r.id === session.repoId);
      if (repo) scanner.observe(path.resolve(session.worktreePath), repo.kind === 'folder', tc);
    }
  });
  ctx.onStop.push(async () => {
    off();
    await scanner.stop();
    await Promise.allSettled(writes);
    await loaded;
  });

  async function forgetSession(sessionId: string): Promise<void> {
    await loaded;
    const affected = new Set(outputs.filter((o) => o.sessionId === sessionId).map((o) => o.repoId));
    if (!affected.size) return;
    outputs = outputs.filter((o) => o.sessionId !== sessionId);
    ctx.bus.emit('preview.changed', { repoIds: [...affected] });
    await writeJson(store, outputs).catch(() => undefined);
  }

  async function recordOutputs(files: Array<{ path: string; sessionId: string; at: number }>): Promise<void> {
    const pending = new Map<string, { entry: StoredOutput; item: PreviewItem }>();
    const versions = new Map(files.map((file) => [file.sessionId, revisions.get(file.sessionId)]));
    for (const file of files) {
      const target = await repoFor(file.path, file.sessionId);
      if (!target || target.rel.startsWith('..') || !isPreviewable(kindOf(target.rel))) continue;
      const entry: StoredOutput = {
        repoId: target.id,
        path: target.rel.split(path.sep).join('/'),
        sessionId: file.sessionId,
        at: file.at,
      };
      const it = await item(target.root, entry);
      if (it) pending.set(it.id, { entry, item: it });
    }
    await loaded;
    const byId = new Map(outputs.map((entry) => [`${entry.repoId}:${entry.path}`, entry]));
    const previousIds = new Set(byId.keys());
    for (const [id, { entry }] of pending) {
      const session = ctx.sessions.get(entry.sessionId);
      const previous = byId.get(id);
      if (
        !session ||
        session.archived ||
        revisions.get(entry.sessionId) !== versions.get(entry.sessionId) ||
        (previous &&
          (previous.at > entry.at || (previous.at === entry.at && previous.sessionId === entry.sessionId)))
      ) {
        pending.delete(id);
        continue;
      }
      byId.set(id, entry);
    }
    if (!pending.size) return;
    const next = [...byId.values()].sort((a, b) => b.at - a.at);
    outputs = next.slice(0, MAX_OUTPUTS);
    const changed = new Set<string>();
    for (const entry of outputs) {
      const updated = pending.get(`${entry.repoId}:${entry.path}`);
      if (!updated) continue;
      changed.add(entry.repoId);
      ctx.bus.emit('preview.output', updated.item);
    }
    for (const entry of next.slice(MAX_OUTPUTS)) {
      if (previousIds.has(`${entry.repoId}:${entry.path}`)) changed.add(entry.repoId);
    }
    if (!changed.size) return;
    ctx.bus.emit('preview.changed', { repoIds: [...changed] });
    await writeJson(store, outputs).catch(() => undefined);
  }

  router.register('preview.list', async ({ repoId, target }) => {
    const repo = await ctx.repos.requireLocation(repoId);
    await loaded;
    const result: PreviewItem[] = [];
    const seen = new Set<string>();
    for (const o of outputs.filter((x) => x.repoId === repoId && (!target || x.path === target))) {
      const it = await item(repo.path, o);
      if (it) {
        result.push(it);
        seen.add(it.path);
      }
    }
    const folder = repo.kind === 'folder';
    const paths = target ? await exactFile(repo.path, folder, target) : await listFiles(repo.path, folder);
    for (const rel of paths) {
      if (seen.has(rel) || (!target && !isPreviewable(kindOf(rel)))) continue;
      const st = await stat(path.join(repo.path, rel)).catch(() => null);
      if (!st?.isFile()) continue;
      result.push({
        id: `${repoId}:${rel}`,
        repoId,
        path: rel,
        kind: target ? linkedKind(rel) : kindOf(rel),
        size: st.size,
        mtimeMs: st.mtimeMs,
        origin: 'file',
      });
    }
    return result;
  });

  router.register('preview.locate', async ({ repoId, path: asked }) => {
    const repo = await ctx.repos.requireLocation(repoId);
    const known = ctx.repos.recent().filter((r) => r.id !== repoId);
    const isFile = async (p: string) => (await stat(p).catch(() => null))?.isFile() ?? false;
    // The repository a file belongs to is its git toplevel, which may be nested inside `repo`.
    const found = async (abs: string) => {
      const top = await toplevel(abs);
      const owner = [repo, ...known].find((r) =>
        top ? r.path === top : r.kind === 'folder' && isWithin(r.path, abs),
      );
      return { abs, repoId: owner?.id ?? null };
    };
    if (path.isAbsolute(asked)) return (await isFile(asked)) ? await found(path.normalize(asked)) : null;
    const direct = await resolveInside(repo.path, asked).catch(() => null);
    if (direct && (await isFile(direct))) return found(direct);
    const nearby = await nearbyFile(repo.path, asked);
    if (nearby) return found(nearby);
    const roots = [...(await nestedRepos(repo.path)), ...known.map((r) => r.path)];
    for (const root of roots) {
      const abs = await resolveInside(root, asked).catch(() => null);
      if (abs && (await isFile(abs))) return await found(abs);
    }
    return null;
  });

  router.register('preview.url', async ({ repoId, path: rel }) => {
    const repo = await ctx.repos.requireLocation(repoId);
    const abs = await resolveInside(repo.path, rel);
    const st = await stat(abs).catch(() => null);
    if (!st?.isFile()) fail('not_found', 'not a file');
    return signedFileUrl(signer, repoId, path.relative(repo.path, abs));
  });

  router.register('preview.page', async (target) => {
    if ('chatUrl' in target) {
      const file = (await opts.chatFile?.(target.chatUrl)) ?? fail('not_found', 'File is unavailable');
      // Outside a checkout there is no saying what else lies in the folder: the page gets only itself.
      return pages.open(file, await toplevel(file));
    }
    const repo = await ctx.repos.requireLocation(target.repoId);
    const abs = await resolveOutsideGit(repo.path, target.path);
    if (!(await stat(abs).catch(() => null))?.isFile()) fail('not_found', 'not a file');
    return pages.open(abs, repo.path);
  });
}

/** The checkout a file belongs to, or null outside any. */
const toplevel = async (abs: string): Promise<string | null> =>
  (await git(path.dirname(abs), ['rev-parse', '--show-toplevel']).catch(() => '')).trim() || null;

/** Git repositories nested inside `root` (git lists an untracked one as a single `dir/` entry). */
async function nestedRepos(root: string): Promise<string[]> {
  const out = await git(root, ['ls-files', '-co', '--exclude-standard', '-z']).catch(() => '');
  return out
    .split('\0')
    .filter((f) => f.endsWith('/') && !f.startsWith(`${REPO_CONFIG_DIR}/`))
    .map((f) => path.join(root, f))
    .slice(0, 50);
}

/**
 * Tracked + untracked-but-not-ignored files; a folder workspace (not a repository) is walked instead:
 * the whole tree minus node_modules and hidden folders, capped like a repository.
 */
async function listFiles(root: string, folder = false): Promise<string[]> {
  if (folder) return walkFiles(root);
  try {
    const out = await git(root, ['ls-files', '-co', '--exclude-standard', '-z']);
    return out
      .split('\0')
      .filter((f) => f && !f.startsWith(`${REPO_CONFIG_DIR}/`))
      .slice(0, MAX_FILES);
  } catch {
    const names = await readdir(root).catch(() => [] as string[]);
    return names.filter((n) => !n.startsWith('.'));
  }
}

/** Every file below `root` (relative paths), skipping node_modules and hidden entries; at most MAX_FILES. */
export async function walkFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    if (out.length >= MAX_FILES) return;
    const entries = await readdir(path.join(root, rel), { withFileTypes: true }).catch(() => []);
    for (const d of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= MAX_FILES) return;
      if (isSkippedDir(d.name)) continue;
      const p = rel ? path.posix.join(rel, d.name) : d.name;
      if (d.isDirectory()) await walk(p);
      else if (d.isFile()) out.push(p);
    }
  };
  await walk('');
  return out;
}

// A direct chat link is not a request to enumerate the workspace. Keep the tree's eligibility
// checks but avoid MAX_FILES, which can hide the entire directory containing the requested file.
async function exactFile(root: string, folder: boolean, target: string): Promise<string[]> {
  const segments = target.split('/');
  if (segments.some((part) => !part || part === '.' || part === '..') || target.includes('\\')) return [];
  const abs = await resolveInside(root, target).catch(() => null);
  if (!abs) return [];
  if (!isPreviewable(kindOf(target))) {
    if (segments.some(isSkippedDir) || sensitivePath(target)) return [];
    const real = await realpath(abs).catch(() => null);
    if (!real || sensitivePath(real)) return [];
  }
  if (folder) return segments.some(isSkippedDir) ? [] : [target];
  if (segments[0] === REPO_CONFIG_DIR) return [];
  const files = await git(root, [
    'ls-files',
    '-co',
    '--exclude-standard',
    '-z',
    '--',
    `:(literal)${target}`,
  ]).catch(() => '');
  return files.split('\0').includes(target) ? [target] : [];
}
