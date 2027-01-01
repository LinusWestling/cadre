import type { SkillInfo } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { skillKey } from './data.ts';

const skill = (p: Partial<SkillInfo>): SkillInfo =>
  ({
    name: 'review',
    scope: 'user',
    description: '',
    path: '/x',
    linkedInto: [],
    claude: 'linked',
    ...p,
  }) as SkillInfo;

describe('skills', () => {
  it('keys a skill by scope, source, plugin and name so same-named skills stay apart', () => {
    expect(skillKey(skill({}))).not.toBe(skillKey(skill({ scope: 'repo' })));
    expect(skillKey(skill({ source: 'plugin', plugin: 'a' }))).not.toBe(
      skillKey(skill({ source: 'plugin', plugin: 'b' })),
    );
  });
});
