import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { type PreviewItem, REPO_CONFIG_DIR } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import { resolveInside } from '../../core/paths.ts';
import type { Router } from '../../core/router.ts';
import { Signer } from '../../core/signing.ts';
import { git } from '../git/runner.ts';
import { createFilesRoute, signedFileUrl } from './files.ts';
import { isPreviewable, kindOf } from './kinds.ts';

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
 * executed on the app origin.
 */
export function registerPreview(router: Router, ctx: DaemonContext): void {
  const signer = new Signer();
  const store = path.join(ctx.config.dataDir, 'preview-outputs.json');
  let outputs: StoredOutput[] = [];
  const loaded = readJson<StoredOutput[]>(store, []).then(
    (o) => {
      outputs = Array.isArray(o) ? o : [];
    },
    () => undefined,
  );
  ctx.httpRoutes.push(createFilesRoute(signer, ctx.repos));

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
      sessionId: o.sessionId,
      origin: 'agent-output',
    };
  };

  /**
   * Which repo does an agent-written path belong to? Paths are relative to the session's own checkout,
   * so they resolve against that session's repo; absolute paths go by prefix over the known repos.
   */
  const repoFor = async (p: string, sessionId: string): Promise<{ id: string; rel: string } | null> => {
    const recent = ctx.repos.recent();
    const s = ctx.sessions.get(sessionId);
    const own = s ? recent.find((r) => r.id === s.repoId) : undefined;
    const abs = path.isAbsolute(p) ? p : own && s ? path.resolve(s.worktreePath || own.path, p) : null;
    if (!abs) return null;
    const inside = (root: string) => abs === root || abs.startsWith(root + path.sep);
    // A session in a worktree of its own: the file is in that checkout, which Preview shows with the session.
    if (own && s?.worktreePath && s.worktreePath !== own.path && inside(s.worktreePath)) {
      const wt = await ctx.repos.track(s.worktreePath).catch(() => null);
      if (wt && wt.path !== own.path) return { id: wt.id, rel: path.relative(wt.path, abs) };
    }
    // The session's repo first, then the most specific known repo that holds the file.
    const hit = [...(own ? [own] : []), ...[...recent].sort((a, b) => b.path.length - a.path.length)].find(
      (r) => inside(r.path),
    );
    return hit ? { id: hit.id, rel: path.relative(hit.path, abs) } : null;
  };

  // Agent outputs: files a session wrote with its edit tools (toolcall.updated.changes), previewable kinds only.
  ctx.bus.onAny((topic, data) => {
    if (topic === 'session.removed') void forgetSession((data as { sessionId: string }).sessionId);
    if (topic !== 'toolcall.updated') return;
    const tc = data as import('@aieditor/shared').ToolCall;
    if (tc.status !== 'completed') return;
    const paths = [...(tc.changes ?? []).map((c) => c.path)];
    for (const p of paths) void recordOutput(p, tc.sessionId);
  });

  /** A deleted chat leaves nothing in the list; the files it wrote stay. */
  async function forgetSession(sessionId: string): Promise<void> {
    await loaded;
    const left = outputs.filter((o) => o.sessionId !== sessionId);
    if (left.length === outputs.length) return;
    outputs = left;
    await writeJson(store, outputs).catch(() => undefined);
  }

  async function recordOutput(p: string, sessionId: string): Promise<void> {
    const target = await repoFor(p, sessionId);
    if (!target || target.rel.startsWith('..') || !isPreviewable(kindOf(target.rel))) return;
    await loaded;
    const entry: StoredOutput = { repoId: target.id, path: target.rel, sessionId, at: Date.now() };
    outputs = [entry, ...outputs.filter((o) => !(o.repoId === entry.repoId && o.path === entry.path))].slice(
      0,
      MAX_OUTPUTS,
    );
    await writeJson(store, outputs).catch(() => undefined);
    const repo = await ctx.repos.require(entry.repoId).catch(() => null);
    const it = repo ? await item(repo.path, entry) : null;
    if (it) ctx.bus.emit('preview.output', it);
  }

  router.register('preview.list', async ({ repoId }) => {
    const repo = await ctx.repos.require(repoId);
    await loaded;
    const result: PreviewItem[] = [];
    const seen = new Set<string>();
    for (const o of outputs.filter((x) => x.repoId === repoId)) {
      const it = await item(repo.path, o);
      if (it) {
        result.push(it);
        seen.add(it.path);
      }
    }
    for (const rel of await listFiles(repo.path, repo.kind === 'folder')) {
      if (seen.has(rel) || !isPreviewable(kindOf(rel))) continue;
      const st = await stat(path.join(repo.path, rel)).catch(() => null);
      if (!st?.isFile()) continue;
      result.push({
        id: `${repoId}:${rel}`,
        repoId,
        path: rel,
        kind: kindOf(rel),
        size: st.size,
        mtimeMs: st.mtimeMs,
        origin: 'file',
      });
    }
    return result;
  });

  router.register('preview.locate', async ({ repoId, path: asked }) => {
    const repo = await ctx.repos.require(repoId);
    const known = ctx.repos.recent().filter((r) => r.id !== repoId);
    const isFile = async (p: string) => (await stat(p).catch(() => null))?.isFile() ?? false;
    // The repository a file belongs to is its git toplevel, which may be nested inside `repo`.
    const found = async (abs: string) => {
      const top = (await git(path.dirname(abs), ['rev-parse', '--show-toplevel']).catch(() => '')).trim();
      return { abs, repoId: [repo, ...known].find((r) => top && r.path === top)?.id ?? null };
    };
    if (path.isAbsolute(asked)) return (await isFile(asked)) ? await found(path.normalize(asked)) : null;
    const roots = [repo.path, ...(await nestedRepos(repo.path)), ...known.map((r) => r.path)];
    for (const root of roots) {
      const abs = await resolveInside(root, asked).catch(() => null);
      if (abs && (await isFile(abs))) return await found(abs);
    }
    return null;
  });

  router.register('preview.url', async ({ repoId, path: rel }) => {
    const repo = await ctx.repos.require(repoId);
    const abs = await resolveInside(repo.path, rel);
    const st = await stat(abs).catch(() => null);
    if (!st?.isFile()) fail('not_found', 'not a file');
    return signedFileUrl(signer, repoId, path.relative(repo.path, abs));
  });
}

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
      if (d.name.startsWith('.') || d.name === 'node_modules') continue;
      const p = rel ? path.posix.join(rel, d.name) : d.name;
      if (d.isDirectory()) await walk(p);
      else if (d.isFile()) out.push(p);
    }
  };
  await walk('');
  return out;
}
