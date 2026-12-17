import { lstat, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { claudeDir, subagentFile } from './subagent.ts';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Folders of Claude's own directory that keep things per conversation, named after its id. */
const PER_SESSION = ['file-history', 'session-env', 'tasks', 'todos', 'debug', 'uploads'];

interface HistoryLine {
  sessionId?: unknown;
  pastedContents?: Record<string, { contentHash?: unknown } | null>;
}

/**
 * Erase Claude Code's own record of these conversations (it has no command for a single one): transcript and
 * sub-agents, file history, and their prompts in the shared `history.jsonl`. Only names that are exactly a
 * conversation's id are touched. `agents` are sub-agents, which Claude keeps in the folder of the conversation they
 * worked for: one whose conversation stays is taken out of there. Returns the ids of which something is, or may be, left.
 */
export async function deleteClaudeHistory(
  ids: readonly string[],
  agents: readonly string[] = [],
  root = claudeDir(),
): Promise<string[]> {
  const valid = new Set(ids.filter((id) => UUID.test(id)));
  const validAgents = agents.filter((id) => /^\w[\w-]*$/.test(id));
  if (!valid.size && !validAgents.length) return [];
  const failed = new Set<string>();
  // A folder that is not there holds nothing. One that can't be read may still hold it.
  const list = (dir: string, about: Iterable<string>) =>
    readdir(dir).catch((e) => {
      if (!isAbsent(e)) for (const id of about) failed.add(id);
      return [] as string[];
    });
  const projects = path.join(root, 'projects');
  const slugs = await list(projects, [...valid, ...validAgents]);
  for (const dir of [
    ...slugs.map((slug) => path.join(projects, slug)),
    ...PER_SESSION.map((name) => path.join(root, name)),
  ]) {
    for (const name of await list(dir, valid)) {
      const id = name.replace(/\.(?:jsonl|json|txt)$/, '');
      if (!valid.has(id)) continue;
      await rm(path.join(dir, name), { recursive: true, force: true }).catch(() => failed.add(id));
    }
  }
  if (validAgents.length)
    for (const slug of slugs)
      for (const parent of await list(path.join(projects, slug), validAgents)) {
        if (!UUID.test(parent)) continue;
        const dir = path.join(projects, slug, parent, 'subagents');
        const names = new Set(await list(dir, validAgents));
        for (const id of validAgents) {
          const file = subagentFile(dir, id);
          for (const own of [file, file.replace(/\.jsonl$/, '.meta.json')])
            if (names.has(path.basename(own))) await rm(own, { force: true }).catch(() => failed.add(id));
        }
      }
  if (valid.size && !(await forgetPrompts(root, valid).catch(() => false)))
    for (const id of valid) failed.add(id);
  return [...failed];
}

const isAbsent = (e: unknown) => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '');

/** Take these conversations' lines out of `history.jsonl`, under the lock Claude Code itself uses for it. */
async function forgetPrompts(root: string, ids: ReadonlySet<string>): Promise<boolean> {
  const file = path.join(root, 'history.jsonl');
  const info = await lstat(file).catch((e) => {
    if (isAbsent(e)) return null;
    throw e;
  });
  if (!info) return true;
  // A link or something else the user set up: not ours to replace.
  if (!info.isFile()) return false;
  const lock = `${file}.lock`;
  if (!(await takeLock(lock))) return false;
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const text = await readFile(file, 'utf8');
    const gone: HistoryLine[] = [];
    const kept = text.split('\n').filter((line) => {
      const entry = parse(line);
      if (typeof entry?.sessionId !== 'string' || !ids.has(entry.sessionId)) return true;
      gone.push(entry);
      return false;
    });
    if (!gone.length) return true;
    const left = kept.join('\n');
    await writeFile(tmp, left, { mode: info.mode & 0o777 });
    // Somebody wrote without the lock meanwhile: leave the file alone rather than lose their line.
    if ((await lstat(file)).size !== Buffer.byteLength(text)) return false;
    await rename(tmp, file);
    // Long pastes are kept by content, so only those no other prompt refers to.
    for (const entry of gone)
      for (const paste of Object.values(entry.pastedContents ?? {})) {
        const hash = paste?.contentHash;
        if (typeof hash === 'string' && /^[0-9a-f]+$/i.test(hash) && !left.includes(hash))
          await rm(path.join(root, 'paste-cache', `${hash}.txt`), { force: true });
      }
    return true;
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
    await rmdir(lock).catch(() => {});
  }
}

function parse(line: string): HistoryLine | null {
  try {
    const v: unknown = JSON.parse(line);
    return v && typeof v === 'object' ? (v as HistoryLine) : null;
  } catch {
    return null;
  }
}

/** A folder that only one process can create. A lock left behind by a crash is not broken: Claude does that itself. */
async function takeLock(lock: string): Promise<boolean> {
  for (let i = 0; i < 20; i++) {
    const taken = await mkdir(lock).then(
      () => true,
      () => false,
    );
    if (taken) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
