import path from 'node:path';
import type { SkillInfo } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import { claudeConfigDir, homeDir } from '../../core/paths.ts';
import type { Router } from '../../core/router.ts';
import { applyImportFix, inspectInstructions } from './instructions.ts';
import { addToExclude, linkSkill, removeFromExclude, unlinkSkill } from './link.ts';
import { claudePlugins } from './plugins.ts';
import {
  markDuplicates,
  SAFE_SKILL_NAME,
  type ScanRoots,
  type Scope,
  scanClaudeOwn,
  scanScope,
  scopeDirs,
} from './scan.ts';

/** Installed Claude plugins and their MCP servers (read by knowledge for the agent tool list). */
export { type ClaudePlugin, claudePlugins, pluginMcpServers } from './plugins.ts';

/**
 * Shared skills (D26, research/skills.md): `~/.agents/skills` and `<repo>/.agents/skills` are canonical;
 * Only Claude needs a link per skill folder in `.claude/skills`.
 * Methods: skills.list/link/unlink, skills.instructions(.fix). Never writes any CLI's own config files.
 */
export function registerSkills(router: Router, ctx: DaemonContext): void {
  /** Digest of each CLAUDE.md/GEMINI.md the UI was last shown, so `fix` can refuse a file that changed since. */
  const shown = new Map<string, string>();

  async function roots(repoId: string | undefined): Promise<ScanRoots> {
    const base = { home: homeDir(), claudeDir: claudeConfigDir() };
    if (!repoId) return base;
    const repo = await ctx.repos.requireLocation(repoId);
    return { ...base, repoPath: repo.path, plainFolder: repo.kind === 'folder' };
  }

  async function list(r: ScanRoots): Promise<SkillInfo[]> {
    const user = await scanScope('user', r);
    const repo = r.repoPath ? await scanScope('repo', r) : [];
    markDuplicates(user, repo);
    // Claude Code's own skills and its plugins' skills: only Claude sees these.
    const plugins = await claudePlugins(r.claudeDir, r.repoPath);
    const claudeRepo = r.repoPath ? await scanClaudeOwn('repo', r) : [];
    const claudeUser = await scanClaudeOwn('user', r, plugins);
    return [...repo, ...claudeRepo, ...user, ...claudeUser];
  }

  /** Validate the request and find the skill folder; `link` needs it to exist, `unlink` may clean up after a deleted skill. */
  async function target(
    repoId: string | undefined,
    scope: Scope,
    name: string,
    mustExist: boolean,
  ): Promise<{ r: ScanRoots; skillDir: string; claudeSkills: string }> {
    if (!SAFE_SKILL_NAME.test(name)) fail('bad_request', 'invalid skill name');
    if (scope === 'repo' && !repoId) fail('bad_request', 'repoId is required for a repo skill');
    const r = await roots(repoId);
    const { skillsRoot, claudeSkills } = scopeDirs(scope, r);
    const skillDir = path.join(skillsRoot, name);
    if (mustExist) {
      const found = (await scanScope(scope, r)).find((s) => s.path === skillDir);
      if (!found) fail('not_found', `no ${scope} skill named ${name}`);
    }
    return { r, skillDir, claudeSkills };
  }

  router.register('skills.list', async ({ repoId }) => list(await roots(repoId)));

  router.register('skills.link', async ({ repoId, name, scope }) => {
    const t = await target(repoId, scope, name, true);
    const created = await linkSkill(t.claudeSkills, name, t.skillDir);
    if (created && scope === 'repo' && t.r.repoPath && !t.r.plainFolder)
      await addToExclude(t.r.repoPath, name);
    return list(t.r);
  });

  router.register('skills.unlink', async ({ repoId, name, scope }) => {
    const t = await target(repoId, scope, name, false);
    await unlinkSkill(t.claudeSkills, name, t.skillDir);
    if (scope === 'repo' && t.r.repoPath && !t.r.plainFolder) await removeFromExclude(t.r.repoPath, name);
    return list(t.r);
  });

  router.register('skills.instructions', async ({ repoId }) => {
    const repo = await ctx.repos.requireLocation(repoId);
    const { files, digests } = await inspectInstructions(repo.path);
    for (const [file, d] of digests) shown.set(`${repoId}:${file}`, d);
    return files;
  });

  router.register('skills.instructions.fix', async ({ repoId, file }) => {
    const repo = await ctx.repos.requireLocation(repoId);
    await applyImportFix(repo.path, file, shown.get(`${repoId}:${file}`));
    shown.delete(`${repoId}:${file}`);
    const { files, digests } = await inspectInstructions(repo.path);
    for (const [f, d] of digests) shown.set(`${repoId}:${f}`, d);
    return files;
  });
}
