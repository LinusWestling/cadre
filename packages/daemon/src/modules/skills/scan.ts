import { lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { PROVIDER_IDS, type SkillInfo } from '@aieditor/shared';
import { parseSkillFile, toolList } from './frontmatter.ts';
import { agentsSkillsDir } from './paths.ts';

export type Scope = 'user' | 'repo';
export type ClaudeState = SkillInfo['claude'];

/** Names we accept for a skill folder when linking: no path separators, no glob characters. */
export const SAFE_SKILL_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const PORTABLE_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_FILE_BYTES = 256 * 1024;

export interface ScanRoots {
  /** The checkout root, when a repo is in view. */
  repoPath?: string;
  /** The workspace is a folder of repositories, not a checkout: git keeps no exclude list for it. */
  plainFolder?: boolean;
  home: string;
  claudeDir: string;
}

/** Where `<scope>`'s skills live (`.agents/skills`) and where Claude looks for its links. */
export function scopeDirs(scope: Scope, roots: ScanRoots): { skillsRoot: string; claudeSkills: string } {
  if (scope === 'repo') {
    const repo = roots.repoPath ?? '';
    return { skillsRoot: agentsSkillsDir(repo), claudeSkills: path.join(repo, '.claude', 'skills') };
  }
  return { skillsRoot: agentsSkillsDir(roots.home), claudeSkills: path.join(roots.claudeDir, 'skills') };
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** Where a symlink points, as an absolute path (Windows junction `\\?\` prefix removed). */
export async function linkTarget(linkPath: string): Promise<string> {
  const raw = (await readlink(linkPath)).replace(/^\\\\\?\\/, '');
  return path.resolve(path.dirname(linkPath), raw);
}

async function sameFolder(a: string, b: string): Promise<boolean> {
  if (path.resolve(a) === path.resolve(b)) return true;
  try {
    return (await realpath(a)) === (await realpath(b));
  } catch {
    return false;
  }
}

/** Does `claudeSkills/<name>` link to our skill folder, or is it missing, or in the way? */
export async function claudeStateOf(
  claudeSkills: string,
  name: string,
  skillDir: string,
): Promise<ClaudeState> {
  const at = path.join(claudeSkills, name);
  let st: Awaited<ReturnType<typeof lstat>>;
  try {
    st = await lstat(at);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
    throw e;
  }
  if (!st.isSymbolicLink()) return 'conflict';
  return (await sameFolder(await linkTarget(at), skillDir)) ? 'linked' : 'conflict';
}

/** The skills of one scope plus loose-file problems; problems about duplicates are added by the caller. */
export async function scanScope(scope: Scope, roots: ScanRoots): Promise<SkillInfo[]> {
  const { skillsRoot, claudeSkills } = scopeDirs(scope, roots);
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(skillsRoot, { withFileTypes: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw e;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const out: SkillInfo[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(skillsRoot, entry.name);
    if (await isDir(full)) {
      const skillFile = path.join(full, 'SKILL.md');
      if (!(await isFile(skillFile))) continue;
      out.push(await readSkill(scope, entry.name, full, skillFile, claudeSkills));
    } else if (/\.md$/i.test(entry.name) && (await isFile(full))) {
      out.push(looseFile(scope, entry.name, full));
    }
  }
  return out;
}

/** A `.md` directly in the skills folder is not a skill, but Kimi would load it as one (research §5). */
function looseFile(scope: Scope, name: string, full: string): SkillInfo {
  return {
    name,
    description: '',
    scope,
    path: full,
    linkedInto: [],
    claude: 'missing',
    problems: [
      `${name} sits directly in the skills folder: Kimi loads it as a skill. Move it into a folder with a SKILL.md or out of the folder.`,
    ],
  };
}

async function readSkill(
  scope: Scope,
  folder: string,
  dir: string,
  skillFile: string,
  claudeSkills: string,
): Promise<SkillInfo> {
  const problems: string[] = [];
  let parsed = parseSkillFile('');
  try {
    const st = await stat(skillFile);
    if (st.size > MAX_FILE_BYTES) problems.push('SKILL.md is unusually large');
    parsed = parseSkillFile((await readFile(skillFile, 'utf8')).slice(0, MAX_FILE_BYTES));
  } catch {
    problems.push('SKILL.md cannot be read');
  }
  const str = (k: string): string => {
    const v = parsed.data[k];
    return (Array.isArray(v) ? v.join(' ') : (v ?? '')).trim();
  };
  const fmName = str('name');
  const description = str('description');
  if (!parsed.hasFrontmatter)
    problems.push('SKILL.md has no frontmatter (--- block) with name and description');
  if (parsed.hasFrontmatter && fmName === '') problems.push('Missing name in the frontmatter');
  if (description === '') problems.push('Missing description: agents decide whether to use a skill from it');
  if (description.length > 1024) problems.push('Description is longer than 1024 characters');
  if (fmName !== '' && fmName !== folder) {
    problems.push(`name "${fmName}" does not match the folder "${folder}"`);
  }
  const effective = fmName || folder;
  if (effective.length > 64) problems.push('Name is longer than 64 characters');
  else if (!PORTABLE_NAME.test(effective)) {
    problems.push('Name should be lowercase letters, digits and single hyphens');
  }
  const allowed = toolList(parsed.data['allowed-tools']);
  const claude = await claudeStateOf(claudeSkills, folder, dir);
  const info: SkillInfo = {
    name: folder,
    description,
    scope,
    path: dir,
    linkedInto: linkedInto(claude),
    claude,
  };
  if (allowed.length > 0) info.allowedTools = allowed;
  if (problems.length > 0) info.problems = problems;
  return info;
}

/** All current providers read `.agents/skills` directly except Claude, which uses our link. */
export const linkedInto = (claude: ClaudeState): string[] =>
  PROVIDER_IDS.filter((id) => id !== 'claude' || claude === 'linked');

/** Mark names that exist both at user and repo level (collisions resolve differently per CLI). */
export function markDuplicates(user: SkillInfo[], repo: SkillInfo[]): void {
  const isSkill = (s: SkillInfo) => path.basename(s.path) === s.name && !/\.md$/i.test(s.name);
  const repoNames = new Set(repo.filter(isSkill).map((s) => s.name));
  const userNames = new Set(user.filter(isSkill).map((s) => s.name));
  const flag = (s: SkillInfo, other: Scope, otherNames: Set<string>) => {
    if (!isSkill(s) || !otherNames.has(s.name)) return;
    s.duplicateOf = other;
    s.problems = [
      ...(s.problems ?? []),
      `Another skill named "${s.name}" exists at ${other} level: Claude prefers the user one, Gemini and Kimi the repo one, Codex lists both`,
    ];
  };
  for (const s of user) flag(s, 'repo', repoNames);
  for (const s of repo) flag(s, 'user', userNames);
}

/**
 * Skills only Claude Code sees: real folders in its own `.claude/skills` (a skill Claude made itself),
 * and the `skills/` of plugins that are on. Our links into `.claude/skills` are the shared skills, skipped.
 */
export async function scanClaudeOwn(
  scope: Scope,
  roots: ScanRoots,
  plugins: Array<{ name: string; dir: string }> = [],
): Promise<SkillInfo[]> {
  const out: SkillInfo[] = [];
  const read = async (dir: string, folder: string, extra: Partial<SkillInfo>) => {
    const skillFile = path.join(dir, 'SKILL.md');
    if (!(await isFile(skillFile))) return;
    let description = '';
    try {
      const parsed = parseSkillFile((await readFile(skillFile, 'utf8')).slice(0, MAX_FILE_BYTES));
      const v = parsed.data.description;
      description = (Array.isArray(v) ? v.join(' ') : (v ?? '')).trim();
    } catch {
      // unreadable: listed without a description
    }
    out.push({
      name: folder,
      description,
      scope,
      path: dir,
      linkedInto: ['claude'],
      claude: 'linked',
      ...extra,
    });
  };
  const { claudeSkills } = scopeDirs(scope, roots);
  let entries: import('node:fs').Dirent[] = [];
  try {
    entries = await readdir(claudeSkills, { withFileTypes: true });
  } catch {
    // no such folder
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.') || !e.isDirectory()) continue; // symlinks (ours) are not isDirectory()
    await read(path.join(claudeSkills, e.name), e.name, { source: 'claude' });
  }
  for (const p of plugins) {
    let list: import('node:fs').Dirent[] = [];
    try {
      list = await readdir(path.join(p.dir, 'skills'), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of list.sort((a, b) => a.name.localeCompare(b.name)))
      if (e.isDirectory() && !e.name.startsWith('.'))
        await read(path.join(p.dir, 'skills', e.name), e.name, { source: 'plugin', plugin: p.name });
  }
  return out;
}
