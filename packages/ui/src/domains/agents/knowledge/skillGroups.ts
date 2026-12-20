import type { SkillInfo } from '@aieditor/shared';

export function skillsForScope<T extends Pick<SkillInfo, 'scope' | 'name' | 'description'>>(
  skills: readonly T[],
  scope: SkillInfo['scope'],
  query: string,
): T[] {
  const match = query.trim().toLowerCase();
  return skills.filter(
    (s) => s.scope === scope && (!match || `${s.name} ${s.description}`.toLowerCase().includes(match)),
  );
}

/** Settings → Skills & guidance: a Claude Code plugin can bring dozens of skills, so they fold into one row per plugin. */
export interface GroupableSkill {
  source?: 'claude' | 'plugin';
  plugin?: string;
}

export function groupSkills<T extends GroupableSkill>(
  skills: readonly T[],
): { own: T[]; plugins: Array<{ name: string; skills: T[] }> } {
  const own: T[] = [];
  const byPlugin = new Map<string, T[]>();
  for (const s of skills) {
    if (s.source !== 'plugin') own.push(s);
    else byPlugin.set(s.plugin ?? 'plugin', [...(byPlugin.get(s.plugin ?? 'plugin') ?? []), s]);
  }
  const plugins = [...byPlugin].map(([name, list]) => ({ name, skills: list }));
  plugins.sort((a, b) => a.name.localeCompare(b.name));
  return { own, plugins };
}

/** Codex, Gemini, Kimi and MiniMax read `.agents/skills`; Claude-only skills (its own folder, plugins) they don't. */
export const othersRead = (s: GroupableSkill): boolean => !s.source;

/** Shared skill folders can be linked; loose Markdown and Claude-owned skills cannot. */
export function canManageSkillLink(skill: GroupableSkill & { name: string; claude: string }): boolean {
  return (
    othersRead(skill) &&
    !/\.md$/i.test(skill.name) &&
    (skill.claude === 'missing' || skill.claude === 'linked')
  );
}
