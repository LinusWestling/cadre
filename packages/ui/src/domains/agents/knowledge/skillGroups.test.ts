import { describe, expect, it } from 'vitest';
import { canManageSkillLink, groupSkills, othersRead, skillsForScope } from './skillGroups.ts';

describe('skill groups', () => {
  it('isolates repository and installed skills before searching names and descriptions', () => {
    const repo = { name: 'review', description: 'Local checks', scope: 'repo' as const };
    const installed = { ...repo, description: 'Shared checks', scope: 'user' as const };
    const plugin = { ...installed, name: 'more', source: 'plugin' };
    const claude = { ...repo, name: 'inspect', source: 'claude' };
    const all = [installed, repo, plugin, claude];
    expect(skillsForScope(all, 'repo', '  ')).toEqual([repo, claude]);
    expect(skillsForScope(all, 'repo', ' REVIEW ')).toEqual([repo]);
    expect(skillsForScope(all, 'user', 'Shared')).toEqual([installed, plugin]);
    expect(skillsForScope(all, 'user', 'local')).toEqual([]);
  });

  it('keeps shared and Claude-only skills in order and folds plugin skills per plugin', () => {
    const skills = [
      { name: 'delegate' },
      { name: 'k2', source: 'plugin' as const, plugin: 'zebra' },
      { name: 'shots', source: 'claude' as const },
      { name: 'basin', source: 'plugin' as const, plugin: 'zebra' },
      { name: 'x', source: 'plugin' as const, plugin: 'aardvark' },
    ];
    const g = groupSkills(skills);
    expect(g.own.map((s) => s.name)).toEqual(['delegate', 'shots']);
    expect(g.plugins.map((p) => [p.name, p.skills.map((s) => s.name)])).toEqual([
      ['aardvark', ['x']],
      ['zebra', ['k2', 'basin']],
    ]);
  });

  it('only skills in .agents/skills are read by the other agents', () => {
    expect(othersRead({})).toBe(true);
    expect(othersRead({ source: 'claude' })).toBe(false);
    expect(othersRead({ source: 'plugin', plugin: 'p' })).toBe(false);
  });
});

it('only offers links for shared skill folders with a manageable Claude link', () => {
  expect(canManageSkillLink({ name: 'review', claude: 'missing' })).toBe(true);
  expect(canManageSkillLink({ name: 'review', claude: 'linked' })).toBe(true);
  expect(canManageSkillLink({ name: 'review.MD', claude: 'missing' })).toBe(false);
  expect(canManageSkillLink({ name: 'review', claude: 'conflict' })).toBe(false);
  expect(canManageSkillLink({ name: 'review', source: 'plugin', claude: 'linked' })).toBe(false);
});
