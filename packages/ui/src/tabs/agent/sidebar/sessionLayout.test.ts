import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { DraftChat } from '../DraftChat.tsx';
import { ArchiveDock } from './ArchiveDock.tsx';
import { SidebarHead } from './SidebarHead.tsx';
import { useSidebarState } from './useSidebarState.ts';

const project = vi.hoisted(() => ({ kind: 'git' }));
vi.mock('../../../state/app.tsx', () => ({
  useApp: () => ({
    api: { role: 'desktop' },
    repos: [{ id: 'repo', name: 'Project', path: '/Project', kind: project.kind }],
    labelOf: () => 'Project',
  }),
}));
vi.mock('../../../api/action.ts', () => ({ useAction: () => [vi.fn(), false] }));
vi.mock('../../../state/overlays.ts', () => ({ useOverlays: () => ({}), overlays: {} }));
vi.mock('../../../domains/settings/data.ts', () => ({
  useSettings: () => ({}),
  useDefaultMode: () => 'ask',
}));
vi.mock('../../../domains/onboarding/data.ts', () => ({ useFirstTask: () => ({ repoId: 'repo' }) }));
vi.mock('../../../design/hooks/usePref.ts', () => ({
  usePref: (_: string, fallback: string) => [fallback, vi.fn()],
  readPref: (_: string, fallback: string) => fallback,
}));
vi.mock('../Composer.tsx', () => ({ Composer: ({ header }: { header: ReactNode }) => header }));

const draft = () =>
  renderToStaticMarkup(
    createElement(DraftChat, {
      agents: [],
      onProvider: vi.fn(),
      onStarting: vi.fn(),
      onCreated: vi.fn(),
      onUnsent: vi.fn(),
    }),
  );

it('defaults a fresh draft to Checkout and offers Worktree as an opt-in', () => {
  const html = draft();
  expect(html).toContain('draft-repo"');
  expect(html).toMatch(/ag-cmp-where.*aria-pressed="true">Checkout<.*aria-pressed="false".*Worktree</);
  expect(html).not.toMatch(/<h1|<p[ >]|starter-tasks|>Where<|draft-repo-add/);
  expect(html).not.toMatch(/Integrations|Another session/);
});

it('shows only the project above a draft in a plain folder', () => {
  project.kind = 'folder';
  const html = draft();
  project.kind = 'git';
  expect(html).toContain('draft-repo"');
  expect(html).not.toMatch(/ag-cmp-where|Worktree|In the folder/);
});

it('keeps Automations as an icon between search and new session', () => {
  const html = renderToStaticMarkup(
    createElement(SidebarHead, {
      filter: { query: '', setQuery: vi.fn(), close: vi.fn() },
      automation: { active: true, open: vi.fn() },
      onNew: vi.fn(),
      onPlusMenu: vi.fn(),
      menuOpen: false,
    }),
  );
  expect(html).toMatch(/session-filter.*aria-label="Automations".*new-session-btn/);
  expect(html.match(/<button/g)).toHaveLength(2);
  expect(html).toContain('aria-pressed="true"');
  expect(html).not.toContain('>Automations');
  expect(html).not.toContain('sidebar-title');
});

function Dock() {
  const ui = useSidebarState(null, new Map());
  return createElement(ArchiveDock, {
    ui,
    chatIds: ['chat'],
    tasks: [
      {
        repoId: 'repo',
        task: { title: 'Task', revision: 1, criteria: [], sessionIds: [], completed: false },
      },
    ],
    onDelete: vi.fn(),
  });
}
it('counts both types in one archive toggle', () => {
  const html = renderToStaticMarkup(createElement(Dock));
  expect(html.match(/<button/g)).toHaveLength(1);
  expect(html).toContain('aria-label="Archive, 2"');
});
