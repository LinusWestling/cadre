import {
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { MEMORY_TYPES, type MemoryEntry, type MemoryList, type MemoryType } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { claudeConfigDir, resolveInside } from '../../core/paths.ts';

/**
 * Claude Code's memory store for one repository: `<claude dir>/projects/<repo path, every
 * non-alphanumeric character a dash>/memory/`, one markdown file per memory with frontmatter
 * (`name`, `description`, `metadata.type`), plus MEMORY.md as the index Claude loads.
 */
export const memoryDir = (repoPath: string): string =>
  path.join(claudeConfigDir(), 'projects', repoPath.replace(/[^A-Za-z0-9]/g, '-'), 'memory');

const INDEX = 'MEMORY.md';

interface Parsed {
  name?: string;
  description?: string;
  type?: string;
  body: string;
}

const unquote = (v: string) => {
  const t = v.trim();
  if (t.length >= 2 && (t[0] === '"' || t[0] === "'") && t.at(-1) === t[0]) {
    try {
      return t[0] === '"' ? (JSON.parse(t) as string) : t.slice(1, -1).replace(/''/g, "'");
    } catch {
      return t.slice(1, -1);
    }
  }
  return t;
};

/** Frontmatter as memories use it: flat keys, and `type` either flat or under `metadata:`. */
export function parseMemory(text: string): Parsed {
  const src = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = src.split('\n');
  if (lines[0]?.trim() !== '---') return { body: src.trim() };
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end < 0) return { body: src.trim() };
  const out: Parsed = {
    body: lines
      .slice(end + 1)
      .join('\n')
      .trim(),
  };
  let inMeta = false;
  for (const l of lines.slice(1, end)) {
    const m = /^(\s*)([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(l);
    if (!m) continue;
    const [, indent, key, value] = m as unknown as [string, string, string, string];
    if (!indent) inMeta = key === 'metadata' && !value.trim();
    const v = unquote(value);
    if (!indent && key === 'name') out.name = v;
    else if (!indent && key === 'description') out.description = v;
    else if (key === 'type' && (!indent || inMeta)) out.type = v;
  }
  return out;
}

const yamlStr = (s: string) => {
  const one = s.replace(/\s*\n\s*/g, ' ').trim();
  return /^[\w][\w .,()/'’-]*$/.test(one) && !/:\s/.test(one) ? one : JSON.stringify(one);
};

export function renderMemory(m: {
  name: string;
  description: string;
  type: MemoryType;
  body: string;
}): string {
  return `---\nname: ${yamlStr(m.name)}\ndescription: ${yamlStr(m.description)}\nmetadata:\n  type: ${m.type}\n---\n\n${m.body.trim()}\n`;
}

const asType = (t: string | undefined): MemoryType =>
  MEMORY_TYPES.includes(t as MemoryType) ? (t as MemoryType) : 'other';

export async function listMemories(repoPath: string): Promise<MemoryList> {
  const dir = memoryDir(repoPath);
  const names = await readdir(dir).catch(() => [] as string[]);
  const memories: MemoryEntry[] = [];
  for (const id of names) {
    if (!id.endsWith('.md') || id === INDEX) continue;
    const file = path.join(dir, id);
    const st = await stat(file).catch(() => null);
    if (!st?.isFile() || st.size > 200_000) continue;
    const p = parseMemory(await readFile(file, 'utf8'));
    memories.push({
      id,
      provider: 'claude',
      type: asType(p.type),
      name: p.name || id.replace(/\.md$/, ''),
      description: p.description ?? '',
      body: p.body,
      updatedAt: st.mtime.toISOString(),
    });
  }
  memories.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { dir, memories };
}

async function writeAtomic(file: string, text: string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, text, 'utf8');
  await rename(tmp, file);
}

/** `memory.md` is a memory of its own on Linux, but the index itself where names ignore case (macOS, Windows). */
async function notTheIndex(dir: string, id: string): Promise<void> {
  if (id.toLowerCase() !== INDEX.toLowerCase()) return;
  const [a, b] = await Promise.all([id, INDEX].map((n) => stat(path.join(dir, n)).catch(() => null)));
  if (id === INDEX || (a && b && a.ino === b.ino && a.dev === b.dev))
    fail('bad_request', 'not a memory file');
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'memory';

/** The index line for a memory: `- [name](file) — description`, Claude's own format. */
const indexLine = (id: string, name: string, description: string) =>
  `- [${name.replace(/[[\]]/g, '')}](${id})${description ? ` — ${description.replace(/\s*\n\s*/g, ' ')}` : ''}`;

async function updateIndex(dir: string, id: string, line: string | null): Promise<void> {
  const file = path.join(dir, INDEX);
  const text = await readFile(file, 'utf8').catch(() => '');
  const lines = text ? text.replace(/\n$/, '').split('\n') : [];
  const at = lines.findIndex((l) => l.includes(`](${id})`));
  if (line === null) {
    if (at < 0) return;
    lines.splice(at, 1);
  } else if (at >= 0) lines[at] = line;
  else lines.push(line);
  await writeAtomic(file, lines.length ? `${lines.join('\n')}\n` : '');
}

export async function saveMemory(
  repoPath: string,
  m: { id?: string; type: MemoryType; name: string; description: string; body: string },
): Promise<MemoryList> {
  const dir = memoryDir(repoPath);
  await mkdir(dir, { recursive: true });
  let id = m.id;
  if (!id) {
    const base = slug(m.name);
    // Compared without case: on macOS and Windows `memory.md` is the index file itself.
    const names = await readdir(dir).catch(() => [] as string[]);
    const taken = new Set([...names, INDEX].map((n) => n.toLowerCase()));
    id = `${base}.md`;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}.md`;
  } else if (!(await stat(path.join(dir, id)).catch(() => null))?.isFile()) {
    throw Object.assign(new Error('that memory no longer exists'), { code: 'not_found' });
  } else await notTheIndex(dir, id);
  await writeAtomic(path.join(dir, id), renderMemory(m));
  await updateIndex(dir, id, indexLine(id, m.name, m.description));
  return listMemories(repoPath);
}

export async function deleteMemory(repoPath: string, id: string): Promise<MemoryList> {
  const dir = memoryDir(repoPath);
  await notTheIndex(dir, id);
  await rm(path.join(dir, id), { force: true });
  await updateIndex(dir, id, null);
  return listMemories(repoPath);
}

const SHARED_HEADING = '## Shared memory';

/** Append a memory to the repo's AGENTS.md under "Shared memory", which every agent reads. */
export async function shareMemory(repoPath: string, id: string): Promise<{ file: string }> {
  const m = (await listMemories(repoPath)).memories.find((x) => x.id === id);
  if (!m) throw Object.assign(new Error('that memory no longer exists'), { code: 'not_found' });
  const at = path.join(repoPath, 'AGENTS.md');
  // A linked AGENTS.md is written where it points, inside the checkout: a rename over it would replace the link.
  const linked = (
    await lstat(at).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    })
  )?.isSymbolicLink();
  if (linked) await resolveInside(repoPath, 'AGENTS.md');
  // A target that does not exist yet is created where the link points.
  const file = linked
    ? await realpath(at).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return path.resolve(repoPath, await readlink(at));
      })
    : at;
  const text = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  const what = (m.description || m.body.split('\n').find((l) => l.trim()) || '').trim();
  const line = `- **${m.name}**${what ? `: ${what}` : ''}`;
  if (text.includes(line)) return { file: at };
  let next = text.replace(/\s*$/, '');
  if (!next.includes(SHARED_HEADING)) next += `${next ? '\n\n' : ''}${SHARED_HEADING}\n`;
  next += `\n${line}\n`;
  await writeAtomic(file, next);
  return { file: at };
}
