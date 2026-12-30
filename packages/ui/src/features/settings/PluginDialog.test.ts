import { APP_NAME } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { PluginSkills } from '../../domains/agents/knowledge/PluginSkills.tsx';
import { releaseKit } from '../../domains/connectors/plugins.ts';
import { PluginDialog } from './PluginDialog.tsx';
import { PluginRows, PluginTile } from './PluginEntries.tsx';

vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ conn: 'open' }) }));
vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({ toast: vi.fn() }) }));

it('reviews the publisher, endpoint and credential with a link to the only view that lists skill text', () => {
  const dialog = renderToStaticMarkup(
    createElement(PluginDialog, {
      initial: { source: `${APP_NAME} catalog`, manifest: releaseKit },
      plugins: [],
      onTest: vi.fn(),
      onPreview: vi.fn(),
      onClose: vi.fn(),
      onDone: vi.fn(),
    }),
  );
  for (const text of [
    'Review plugin',
    'Publisher',
    'https://api.githubcopilot.com/mcp/',
    'Authorization',
    '1 bundled skill',
    'Skills &amp; guidance',
    'Set up plugin',
  ])
    expect(dialog).toContain(text);
  const knowledge = renderToStaticMarkup(
    createElement(PluginSkills, { manifest: releaseKit, preview: true }),
  );
  for (const skill of releaseKit.skills) {
    expect(dialog).not.toContain(skill.name);
    expect(dialog).not.toContain(skill.instructions);
    expect(knowledge).toContain(skill.name);
    expect(knowledge).toContain(skill.instructions);
  }
});
it('blocks an open review when that ID has been reinstalled at the same version', () => {
  const installed = { manifest: releaseKit, revision: crypto.randomUUID() };
  const dialog = renderToStaticMarkup(
    createElement(PluginDialog, {
      initial: { source: 'Installed', manifest: releaseKit, installed },
      plugins: [{ ...installed, revision: crypto.randomUUID() }],
      onTest: vi.fn(),
      onPreview: vi.fn(),
      onClose: vi.fn(),
      onDone: vi.fn(),
    }),
  );
  expect(dialog).toContain('changed during review');
  expect(dialog).not.toContain('Remove');
  expect(dialog).not.toContain('Replace credential');
});

it('offers a comparison before replacing an older installation with a pasted manifest', () => {
  const dialog = renderToStaticMarkup(
    createElement(PluginDialog, {
      initial: { source: 'Manifest', manifest: { ...releaseKit, version: '1.1.0' } },
      plugins: [{ manifest: releaseKit, revision: crypto.randomUUID() }],
      onTest: vi.fn(),
      onPreview: vi.fn(),
      onClose: vi.fn(),
      onDone: vi.fn(),
    }),
  );
  expect(dialog).toContain('Review update');
  expect(dialog).not.toContain('Install plugin');
});

it('matches server health to the owning revision and keeps catalog identity separate from a matching ID', () => {
  const revision = crypto.randomUUID();
  const installed = { manifest: releaseKit, revision };
  const rows = (key: string) =>
    renderToStaticMarkup(
      createElement(PluginRows, {
        plugins: [installed],
        onOpen: vi.fn(),
        checks: new Map([['release-github', 'testing' as const]]),
        connectors: [
          {
            plugin: { id: releaseKit.id, revision: key },
            name: 'release-github',
            transport: 'http',
            headers: ['Authorization'],
            enabled: true,
            env: [],
          },
        ],
      }),
    );
  expect(rows(revision)).toContain('Testing…');
  expect(rows('old')).not.toContain('Testing…');
  expect(rows(revision)).not.toContain('release-notes');
  const tile = renderToStaticMarkup(
    createElement(PluginTile, {
      bundled: { manifest: { ...releaseKit, author: 'Someone else' }, revision },
      onOpen: vi.fn(),
      disabled: false,
    }),
  );
  expect(tile).toContain('ID in use');
  expect(tile).not.toContain('Installed');
});
