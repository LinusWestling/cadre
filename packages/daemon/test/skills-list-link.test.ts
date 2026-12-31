import { execFileSync } from 'node:child_process';
import { lstat, mkdir, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { APP_NAME, type SkillInfo } from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addExcludeLine,
  createDirLink,
  excludeFile,
  linkTypeFor,
  removeExcludeLine,
} from '../src/modules/skills/link.ts';
import { type Harness, makeHarness, skillText, writeSkill } from './skills-harness.ts';
import { emptyRepo } from './support/git.ts';

let h: Harness;
let repo: Awaited<ReturnType<typeof emptyRepo>>;
let repoId: string;
let repoPath: string;
let userRoot: string;
let repoRoot: string;

beforeEach(async () => {
  h = await makeHarness();
  repo = await emptyRepo();
  repoPath = await realpath(repo.dir);
  userRoot = path.join(h.home, '.agents', 'skills');
  repoRoot = path.join(repoPath, '.agents', 'skills');
  repoId = (await h.rpc('repo.open', { path: repoPath })).id;
});
afterEach(async () => {
  await h.cleanup();
  await repo.cleanup();
});

const byName = (list: SkillInfo[], name: string, scope?: string) =>
  list.find((s) => s.name === name && (!scope || s.scope === scope));

describe('skills.list', () => {
  it('is empty without any skills folder', async () => {
    expect(await h.rpc('skills.list', {})).toEqual([]);
    expect(await h.rpc('skills.list', { repoId })).toEqual([]);
  });

  it('lists user and repo skills with parsed metadata', async () => {
    await writeSkill(userRoot, 'pdf-tools', skillText('pdf-tools', '"Work with PDFs: read, merge"'));
    await writeSkill(
      repoRoot,
      'deploy',
      skillText('deploy', 'Ship it', 'allowed-tools: Bash(git *), Read\n'),
    );
    const list = await h.rpc('skills.list', { repoId });
    expect(list.map((s) => `${s.scope}:${s.name}`)).toEqual(['repo:deploy', 'user:pdf-tools']);
    const deploy = byName(list, 'deploy') as SkillInfo;
    expect(deploy).toMatchObject({
      description: 'Ship it',
      path: path.join(repoRoot, 'deploy'),
      allowedTools: ['Bash(git *)', 'Read'],
      claude: 'missing',
      linkedInto: ['codex', 'gemini', 'kimi', 'minimax', 'grok', 'muse', 'copilot', 'mistral'],
    });
    expect(deploy.problems).toBeUndefined();
    expect(byName(list, 'pdf-tools')?.description).toBe('Work with PDFs: read, merge');
    expect(byName(list, 'pdf-tools')?.allowedTools).toBeUndefined();
  });

  it('without repoId only user skills are listed', async () => {
    await writeSkill(userRoot, 'a', skillText('a'));
    await writeSkill(repoRoot, 'b', skillText('b'));
    expect((await h.rpc('skills.list', {})).map((s) => s.name)).toEqual(['a']);
  });

  it('accepts YAML list and folded descriptions', async () => {
    await writeSkill(
      userRoot,
      'multi',
      '---\nname: multi\ndescription: >\n  A long\n  description\nallowed-tools:\n  - Read\n  - Bash(ls)\n---\n',
    );
    const s = byName(await h.rpc('skills.list', {}), 'multi') as SkillInfo;
    expect(s.description).toBe('A long description');
    expect(s.allowedTools).toEqual(['Read', 'Bash(ls)']);
  });

  it('reports problems', async () => {
    await writeSkill(userRoot, 'no-desc', '---\nname: no-desc\n---\n');
    await writeSkill(userRoot, 'empty-desc', '---\nname: empty-desc\ndescription: ""\n---\n');
    await writeSkill(userRoot, 'folder-x', skillText('other-name'));
    await writeSkill(userRoot, 'Bad_Name', skillText('Bad_Name'));
    await writeSkill(userRoot, 'x'.repeat(65), skillText('x'.repeat(65)));
    await writeSkill(userRoot, 'plain', 'no frontmatter at all\n');
    await writeFile(path.join(userRoot, 'loose.md'), '# loose\n');
    await mkdir(path.join(userRoot, 'not-a-skill'), { recursive: true });
    const list = await h.rpc('skills.list', {});
    const probs = (n: string) => (byName(list, n)?.problems ?? []).join(' | ');
    expect(probs('no-desc')).toMatch(/Missing description/);
    expect(probs('empty-desc')).toMatch(/Missing description/);
    expect(probs('folder-x')).toMatch(/does not match the folder/);
    expect(probs('Bad_Name')).toMatch(/lowercase/);
    expect(probs('x'.repeat(65))).toMatch(/longer than 64/);
    expect(probs('plain')).toMatch(/no frontmatter/);
    expect(probs('loose.md')).toMatch(/Kimi loads it as a skill/);
    expect(byName(list, 'not-a-skill')).toBeUndefined();
  });

  it('flags a name that exists at both levels', async () => {
    await writeSkill(userRoot, 'shared', skillText('shared'));
    await writeSkill(repoRoot, 'shared', skillText('shared'));
    const list = await h.rpc('skills.list', { repoId });
    expect(byName(list, 'shared', 'user')?.duplicateOf).toBe('repo');
    expect(byName(list, 'shared', 'repo')?.duplicateOf).toBe('user');
    expect(byName(list, 'shared', 'repo')?.problems?.join()).toMatch(/Another skill named "shared"/);
  });

  it('classifies the Claude link: linked, conflict (real folder, foreign link), missing', async () => {
    const dir = await writeSkill(repoRoot, 'mine', skillText('mine'));
    await writeSkill(repoRoot, 'real', skillText('real'));
    await writeSkill(repoRoot, 'foreign', skillText('foreign'));
    await mkdir(path.join(repoPath, '.claude', 'skills', 'real'), { recursive: true });
    await symlink(dir, path.join(repoPath, '.claude', 'skills', 'mine'), 'dir');
    await symlink(dir, path.join(repoPath, '.claude', 'skills', 'foreign'), 'dir');
    const list = await h.rpc('skills.list', { repoId });
    expect(byName(list, 'mine')?.claude).toBe('linked');
    expect(byName(list, 'mine')?.linkedInto).toEqual([
      'claude',
      'codex',
      'gemini',
      'kimi',
      'minimax',
      'grok',
      'muse',
      'copilot',
      'mistral',
    ]);
    expect(byName(list, 'real')?.claude).toBe('conflict');
    expect(byName(list, 'foreign')?.claude).toBe('conflict');
    expect(byName(list, 'real')?.linkedInto).not.toContain('claude');
  });

  it('uses CLAUDE_CONFIG_DIR for user skills', async () => {
    const dir = await writeSkill(userRoot, 'u', skillText('u'));
    await mkdir(path.join(h.claudeDir, 'skills'), { recursive: true });
    await symlink(dir, path.join(h.claudeDir, 'skills', 'u'), 'dir');
    expect(byName(await h.rpc('skills.list', {}), 'u')?.claude).toBe('linked');
  });

  it('answers not_found for an unknown repo and is readable by devices', async () => {
    const r = await h.call('skills.list', { repoId: 'nope' });
    expect(r.ok).toBe(false);
    expect((await h.call('skills.list', {}, 'device')).ok).toBe(true);
  });
});

describe('skills.link / skills.unlink (repo scope)', () => {
  const link = (name: string) => h.rpc('skills.link', { repoId, name, scope: 'repo' });
  const unlink = (name: string) => h.rpc('skills.unlink', { repoId, name, scope: 'repo' });
  const claudeLink = (name: string) => path.join(repoPath, '.claude', 'skills', name);

  it('creates one symlink per skill folder, in a real .claude/skills, and hides it from git', async () => {
    const dir = await writeSkill(repoRoot, 'deploy', skillText('deploy'));
    await writeSkill(repoRoot, 'lint', skillText('lint'));
    const list = await link('deploy');
    expect(byName(list, 'deploy')?.claude).toBe('linked');
    expect(byName(list, 'lint')?.claude).toBe('missing');
    expect((await lstat(claudeLink('deploy'))).isSymbolicLink()).toBe(true);
    expect(await readlink(claudeLink('deploy'))).toBe(dir);
    expect((await lstat(path.join(repoPath, '.claude', 'skills'))).isDirectory()).toBe(true);
    expect((await lstat(path.join(repoPath, '.claude', 'skills'))).isSymbolicLink()).toBe(false);
    expect(await readFile(path.join(repoPath, '.claude', 'skills', 'deploy', 'SKILL.md'), 'utf8')).toContain(
      'deploy',
    );
    const exclude = await readFile(await excludeFile(repoPath), 'utf8');
    expect(exclude).toContain(`# ${APP_NAME} skill links\n/.claude/skills/deploy\n`);
    expect(repo.git('status', '--porcelain', '-uall')).not.toContain('.claude');
  });

  it('is idempotent: second link changes nothing and the exclude line appears once', async () => {
    await writeSkill(repoRoot, 'deploy', skillText('deploy'));
    await writeSkill(repoRoot, 'lint', skillText('lint'));
    await link('deploy');
    await link('deploy');
    await link('lint');
    const exclude = await readFile(await excludeFile(repoPath), 'utf8');
    expect(exclude.match(/\/\.claude\/skills\/deploy/g)).toHaveLength(1);
    expect(exclude.match(new RegExp(`# ${APP_NAME} skill links`, 'g'))).toHaveLength(1);
    expect(exclude).toContain('/.claude/skills/lint');
  });

  it('refuses to replace a real folder or a foreign link and leaves it untouched', async () => {
    await writeSkill(repoRoot, 'real', skillText('real'));
    await writeSkill(repoRoot, 'foreign', skillText('foreign'));
    await mkdir(claudeLink('real'), { recursive: true });
    await writeFile(path.join(claudeLink('real'), 'keep.txt'), 'mine');
    const other = path.join(repoPath, 'elsewhere');
    await mkdir(other);
    await symlink(other, claudeLink('foreign'), 'dir');
    for (const name of ['real', 'foreign']) {
      const r = await h.call('skills.link', { repoId, name, scope: 'repo' });
      expect(r).toMatchObject({ ok: false, error: { code: 'conflict' } });
    }
    expect(await readFile(path.join(claudeLink('real'), 'keep.txt'), 'utf8')).toBe('mine');
    expect(await readlink(claudeLink('foreign'))).toBe(other);
    // nothing was added to the exclude file
    const exclude = await readFile(await excludeFile(repoPath), 'utf8').catch(() => '');
    expect(exclude).not.toContain('skill links');
  });

  it('refuses when .claude/skills itself is a link', async () => {
    await writeSkill(repoRoot, 'deploy', skillText('deploy'));
    await mkdir(path.join(repoPath, '.claude'), { recursive: true });
    const other = path.join(repoPath, 'elsewhere');
    await mkdir(other);
    await symlink(other, path.join(repoPath, '.claude', 'skills'), 'dir');
    expect(await h.call('skills.link', { repoId, name: 'deploy', scope: 'repo' })).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    expect((await h.rpc('skills.list', { repoId })).length).toBe(1);
  });

  it('rejects unknown skills, bad names and repo scope without repoId', async () => {
    expect(await h.call('skills.link', { repoId, name: 'ghost', scope: 'repo' })).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
    for (const name of ['../x', 'a/b', '.hidden', 'a*b']) {
      expect(await h.call('skills.link', { repoId, name, scope: 'repo' })).toMatchObject({
        ok: false,
        error: { code: 'bad_request' },
      });
    }
    expect(await h.call('skills.link', { name: 'x', scope: 'repo' })).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    expect((await h.call('skills.link', { repoId, name: 'x', scope: 'repo' }, 'device')).ok).toBe(false);
  });

  it('unlink removes our link and its exclude line (and the marker with the last one)', async () => {
    const dir = await writeSkill(repoRoot, 'deploy', skillText('deploy'));
    await writeSkill(repoRoot, 'lint', skillText('lint'));
    await link('deploy');
    await link('lint');
    const list = await unlink('deploy');
    expect(byName(list, 'deploy')?.claude).toBe('missing');
    await expect(lstat(claudeLink('deploy'))).rejects.toThrow();
    expect(await readFile(path.join(dir, 'SKILL.md'), 'utf8')).toContain('deploy'); // target stays
    let exclude = await readFile(await excludeFile(repoPath), 'utf8');
    expect(exclude).not.toContain('skills/deploy');
    expect(exclude).toContain('/.claude/skills/lint');
    await unlink('lint');
    exclude = await readFile(await excludeFile(repoPath), 'utf8');
    expect(exclude).not.toContain('skill links');
    await unlink('lint'); // unlinking twice is fine
  });

  it('unlink never removes a real folder or a link pointing elsewhere', async () => {
    await writeSkill(repoRoot, 'real', skillText('real'));
    await writeSkill(repoRoot, 'foreign', skillText('foreign'));
    await mkdir(claudeLink('real'), { recursive: true });
    const other = path.join(repoPath, 'elsewhere');
    await mkdir(other);
    await symlink(other, claudeLink('foreign'), 'dir');
    for (const name of ['real', 'foreign']) {
      expect(await h.call('skills.unlink', { repoId, name, scope: 'repo' })).toMatchObject({
        ok: false,
        error: { code: 'conflict' },
      });
      expect((await lstat(claudeLink(name))).isSymbolicLink()).toBe(name === 'foreign');
    }
  });

  it('unlink cleans a dangling link of a deleted skill', async () => {
    const dir = await writeSkill(repoRoot, 'gone', skillText('gone'));
    await link('gone');
    await rm(dir, { recursive: true });
    const list = await unlink('gone');
    expect(list).toEqual([]);
    await expect(lstat(claudeLink('gone'))).rejects.toThrow();
  });

  it('works in a linked git worktree and writes the shared info/exclude', async () => {
    await writeSkill(repoRoot, 'deploy', skillText('deploy'));
    repo.git('add', '.');
    repo.git('-c', 'user.name=T', '-c', 'user.email=t@e.invalid', 'commit', '-qm', 'skills');
    const wtPath = `${repoPath}-wt`;
    repo.git('worktree', 'add', '-q', wtPath, '-b', 'feature');
    try {
      const wtId = (await h.rpc('repo.open', { path: wtPath })).id;
      expect(wtId).not.toBe(repoId);
      const list = await h.rpc('skills.link', { repoId: wtId, name: 'deploy', scope: 'repo' });
      expect(byName(list, 'deploy')?.claude).toBe('linked');
      const wtReal = await realpath(wtPath);
      expect(await readlink(path.join(wtReal, '.claude', 'skills', 'deploy'))).toBe(
        path.join(wtReal, '.agents', 'skills', 'deploy'),
      );
      const exclude = await readFile(await excludeFile(wtReal), 'utf8');
      expect(exclude).toContain('/.claude/skills/deploy');
      expect(await excludeFile(wtReal)).toBe(await excludeFile(repoPath));
      const wtGit = (...a: string[]) => repo.git('-C', wtReal, ...a);
      expect(wtGit('status', '--porcelain', '-uall')).not.toContain('.claude');
      // the main checkout has no link of its own
      expect(byName(await h.rpc('skills.list', { repoId }), 'deploy')?.claude).toBe('missing');
    } finally {
      await rm(wtPath, { recursive: true, force: true });
    }
  });
});

describe('skills.link / skills.unlink (user scope)', () => {
  it('adds only our own link beside Claude-owned folders', async () => {
    await writeSkill(userRoot, 'pdf-tools', skillText('pdf-tools'));
    await mkdir(path.join(h.claudeDir, 'skills', 'synced', 'x'), { recursive: true });
    await mkdir(path.join(h.claudeDir, 'skills', '.trash'), { recursive: true });
    const list = await h.rpc('skills.link', { name: 'pdf-tools', scope: 'user' });
    expect(byName(list, 'pdf-tools')?.claude).toBe('linked');
    expect(await readlink(path.join(h.claudeDir, 'skills', 'pdf-tools'))).toBe(
      path.join(userRoot, 'pdf-tools'),
    );
    expect((await lstat(path.join(h.claudeDir, 'skills', 'synced'))).isDirectory()).toBe(true);
    // no exclude/repo side effects, nothing written in the repo
    expect(repo.git('status', '--porcelain', '-uall')).toBe('');
    const after = await h.rpc('skills.unlink', { name: 'pdf-tools', scope: 'user' });
    expect(byName(after, 'pdf-tools')?.claude).toBe('missing');
    expect((await lstat(path.join(h.claudeDir, 'skills', 'synced'))).isDirectory()).toBe(true);
    expect((await lstat(path.join(h.claudeDir, 'skills', '.trash'))).isDirectory()).toBe(true);
  });

  it('refuses a user skills folder that is a link', async () => {
    await writeSkill(userRoot, 's', skillText('s'));
    await mkdir(h.claudeDir, { recursive: true });
    const other = path.join(h.home, 'dotfiles-skills');
    await mkdir(other);
    await symlink(other, path.join(h.claudeDir, 'skills'), 'dir');
    expect(await h.call('skills.link', { name: 's', scope: 'user' })).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
  });
});

describe('link helpers', () => {
  it('uses junctions on Windows and directory symlinks elsewhere', () => {
    expect(linkTypeFor('win32')).toBe('junction');
    expect(linkTypeFor('darwin')).toBe('dir');
    expect(linkTypeFor('linux')).toBe('dir');
  });

  it('createDirLink creates a working link for the win32 branch too and reports EEXIST as conflict', async () => {
    const target = path.join(h.home, 't');
    await mkdir(target);
    await writeFile(path.join(target, 'f'), 'x');
    const at = path.join(h.home, 'l');
    await createDirLink(target, at, 'win32');
    expect(await readFile(path.join(at, 'f'), 'utf8')).toBe('x');
    await expect(createDirLink(target, at)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('exclude text editing is pure and idempotent', () => {
    const a = addExcludeLine('node_modules\n', '/.claude/skills/a');
    expect(a).toBe(`node_modules\n# ${APP_NAME} skill links\n/.claude/skills/a\n`);
    expect(addExcludeLine(a, '/.claude/skills/a')).toBe(a);
    const b = addExcludeLine(`${a}other\n`, '/.claude/skills/b');
    expect(b).toBe(`node_modules\n# ${APP_NAME} skill links\n/.claude/skills/a\n/.claude/skills/b\nother\n`);
    expect(removeExcludeLine(b, '/.claude/skills/a')).toBe(
      `node_modules\n# ${APP_NAME} skill links\n/.claude/skills/b\nother\n`,
    );
    expect(removeExcludeLine(a, '/.claude/skills/a')).toBe('node_modules\n');
    expect(removeExcludeLine(a, '/.claude/skills/zzz')).toBe(a);
    expect(addExcludeLine('', '/.claude/skills/a')).toBe(`# ${APP_NAME} skill links\n/.claude/skills/a\n`);
  });
});

describe('skills in a plain folder (no git repository)', () => {
  it('links and unlinks without failing on the missing info/exclude', async () => {
    const folder = path.join(h.home, 'workspace');
    await mkdir(path.join(folder, 'app'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: path.join(folder, 'app') });
    await writeSkill(path.join(folder, '.agents', 'skills'), 'deploy', skillText('deploy', 'Ship it'));
    const opened = await h.rpc('repo.open', { path: folder, folder: true });
    expect(opened.kind).toBe('folder');

    const args = { repoId: opened.id, name: 'deploy', scope: 'repo' } as const;
    const linked = await h.rpc('skills.link', args);
    expect(byName(linked, 'deploy', 'repo')?.claude).toBe('linked');
    const unlinked = await h.rpc('skills.unlink', args);
    expect(byName(unlinked, 'deploy', 'repo')?.claude).toBe('missing');
  });
});
