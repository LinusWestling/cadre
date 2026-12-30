import type { AutomationRun } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AutomationDetail } from './AutomationDetail.tsx';
import { Automations } from './Automations.tsx';
import { automationDraft } from './model.ts';

vi.mock('../../../state/app.tsx', () => ({
  useApp: () => ({
    repos: [
      { id: 'hidden', name: 'Private repository', hidden: true },
      { id: 'visible', name: 'Storefront' },
    ],
    repo: { id: 'hidden' },
    labelOf: (repo: { name: string }) => repo.name,
  }),
}));

vi.mock('../../../domains/connectors/data.ts', () => ({
  useConnectors: () => ({
    connectors: [
      { name: 'posthog', enabled: true },
      { name: 'bundled', enabled: true, plugin: { id: 'kit', revision: 'one' } },
    ],
  }),
}));

const status = { loading: false, error: null as string | null, github: false };
vi.mock('../../../domains/automations/data.ts', () => ({
  useAutomations: () => ({
    loading: status.loading,
    error: status.error,
    jobs: [],
    runs: [],
    access: { github: status.github, sentry: false, mcp: ['posthog'] },
  }),
}));

const props = { onContinue: vi.fn(), onIntegrations: vi.fn() };

describe('Automations', () => {
  it('omits hidden repositories from the list filter', () => {
    const html = renderToStaticMarkup(createElement(Automations, props));
    expect(html).toContain('Storefront');
    expect(html).not.toContain('Private repository');
  });

  it('shows that MCP tools are for chat, and defaults to a visible repository', () => {
    const html = renderToStaticMarkup(
      createElement(Automations, { ...props, initial: { source: { kind: 'mcp', name: 'posthog' } } }),
    );
    expect(html).not.toContain('Read only');
    expect(html).toContain('value="visible" selected=""');
    expect(html).toContain('PostHog');
    expect(html).not.toContain('bundled');
  });
});

it('renders collected issues in the latest run and shows only older runs in history', () => {
  const job = {
    ...automationDraft('visible', { name: 'Production', source: { kind: 'sentry', project: 'shop/web' } }),
    id: 'prod',
    revision: 1,
    nextAt: 900_000,
  };
  const latest: AutomationRun = {
    id: 'latest',
    job,
    at: 120_000,
    preview: false,
    status: 'ready',
    count: 2,
    context: 'WEB-1 · <script>\nWEB-2 · Session expiry',
  };
  const action = vi.fn();
  const html = renderToStaticMarkup(
    createElement(AutomationDetail, {
      job,
      repo: 'Storefront',
      runs: [latest, { ...latest, id: 'prior', at: 60_000, count: 0, context: '' }],
      now: 0,
      access: { github: false, sentry: false, mcp: [] },
      allowed: false,
      busy: false,
      previewing: false,
      onBack: action,
      onEdit: action,
      onPreview: action,
      onToggle: action,
      onRemove: action,
      onOpenRun: action,
      onContinue: action,
      onIntegrations: action,
    }),
  );
  expect(html).toContain('Latest run');
  expect(html).toContain('2 open issues');
  expect(html).toContain('&lt;script&gt;');
  expect(html).toContain('WEB-2');
  expect(html).toContain('Earlier runs');
  expect(html).toContain('No open issues');
  expect(html).toContain('Access off');
  expect(html).toContain('Continue in chat');
  expect(action).not.toHaveBeenCalled();
});

it('distinguishes checking, failed, disabled and enabled GitHub issue reads in the schedule editor', () => {
  const render = () =>
    renderToStaticMarkup(
      createElement(Automations, { ...props, initial: { source: { kind: 'github', project: 'acme/shop' } } }),
    );
  try {
    status.loading = true;
    expect(render()).toContain('Checking access');
    expect(render()).not.toContain('Access off');
    status.loading = false;
    status.error = 'Disconnected';
    expect(render()).toContain('Disconnected');
    expect(render()).not.toContain('Access off');
    status.error = null;
    expect(render()).toContain('aria-checked="false"');
    status.github = true;
    const enabled = render();
    expect(enabled).toContain('aria-checked="true"');
    expect(enabled).not.toContain('Access off');
    expect(enabled).toMatch(/class="seg navigation"/);
    expect(enabled).not.toMatch(/type="submit"[^>]*disabled/);
  } finally {
    Object.assign(status, { loading: false, error: null, github: false });
  }
});
