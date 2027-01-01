import type { SkillInfo } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { useSkills } from './data.ts';
import { SkillsView } from './SkillsView.tsx';

vi.mock('./data.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./data.ts')>()),
  useSkills: vi.fn(),
}));

it('loads the installed list without repository context', () => {
  const installed: SkillInfo = {
    name: 'review',
    description: 'Review project changes',
    scope: 'user',
    path: '/home/user/.agents/skills/review',
    linkedInto: [],
    claude: 'missing',
  };
  vi.mocked(useSkills).mockReturnValue({
    skills: [installed],
    error: undefined,
    link: vi.fn(),
    busy: false,
  });
  const markup = renderToStaticMarkup(createElement(SkillsView));
  expect(useSkills).toHaveBeenCalledWith(undefined);
  expect(markup).toContain('data-testid="kn-skill-row"');
  expect(markup).toContain('Review project changes');
  expect(markup).not.toContain(installed.path);
});
