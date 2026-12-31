import { readFileSync } from 'node:fs';
import type { AutomationRun } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AutomationDetail, AutomationRunView } from './AutomationDetail.tsx';
import { Automations } from './Automations.tsx';
import { automationDraft } from './model.ts';

vi.mock('../../../domains/agents/data.ts', () => ({ useModels: () => [] }));
vi.mock('../../../domains/settings/data.ts', () => ({ useDefaultMode: () => 'yolo' }));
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

const defaults = {
  loading: false,
  loaded: true,
  confirmed: true,
  error: null as string | null,
  github: false,
};
const status = { ...defaults };
vi.mock('../../../domains/automations/data.ts', () => ({
  useAutomations: () => ({
    loading: status.loading,
    loaded: status.loaded,
    confirmed: status.confirmed,
    error: status.error,
    retry: () => {},
    busy: false,
    jobs: [
      {
        ...automationDraft('visible', { name: 'Saved issue triage' }),
        id: 'saved',
        revision: 1,
        nextAt: 900000,
      },
    ],
    runs: [],
    access: { github: status.github, sentry: false, mcp: ['posthog'] },
    save: () => {},
    remove: () => {},
    preview: () => {},
    setAccess: () => {},
  }),
}));

const props = { onContinue: vi.fn(), onOpenSession: vi.fn(), onIntegrations: vi.fn() };
const editor = () =>
  renderToStaticMarkup(
    createElement(Automations, { ...props, initial: { source: { kind: 'github', project: 'acme/shop' } } }),
  );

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

  it('keeps the schedules and offers a retry when a refresh fails', () => {
    try {
      Object.assign(status, { confirmed: false, error: 'Disconnected' });
      const html = renderToStaticMarkup(createElement(Automations, props));
      expect(html).toContain('Disconnected');
      expect(html).toContain('Retry');
      expect(html).toContain('Saved issue triage');
      expect(html).toMatch(/aria-label="Enable Saved issue triage"[^>]*disabled/);
    } finally {
      Object.assign(status, defaults);
    }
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
      onOpenSession: action,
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

it('distinguishes the first check, a failed check and a denied grant in the schedule editor', () => {
  try {
    Object.assign(status, { loading: true, loaded: false, confirmed: false });
    expect(editor()).toContain('Checking access');
    expect(editor()).not.toContain('Access off');
    Object.assign(status, { loading: false, error: 'Disconnected' });
    const failed = editor();
    expect(failed).toContain('Disconnected');
    expect(failed).toContain('Retry');
    expect(failed).not.toContain('Access off');
    Object.assign(status, { loaded: true, confirmed: true, error: null });
    expect(editor()).toContain('aria-checked="false"');
    expect(editor()).toContain('Enable GitHub issue reads under Input');
    status.github = true;
    const enabled = editor();
    expect(enabled).toContain('aria-checked="true"');
    expect(enabled).not.toContain('Access off');
    expect(enabled).toContain('Each run starts a session in this repository');
    expect(enabled).toMatch(/class="seg navigation"/);
    expect(enabled).not.toMatch(/type="submit"[^>]*disabled/);
  } finally {
    Object.assign(status, defaults);
  }
});

it('keeps the granted toggle and the schedule while a refresh is unconfirmed, and holds writes back', () => {
  try {
    Object.assign(status, { github: true, confirmed: false });
    const html = editor();
    expect(html).toContain('aria-checked="true"');
    expect(html).toMatch(/class="seg navigation"/);
    expect(html).not.toContain('Checking access');
    expect(html).toMatch(/role="switch"[^>]*disabled/);
    expect(html).toMatch(/type="submit"[^>]*disabled/);
  } finally {
    Object.assign(status, defaults);
  }
});

it('keeps a failed refresh retryable without taking the granted toggle away', () => {
  try {
    Object.assign(status, { github: true, confirmed: false, error: 'Disconnected' });
    const html = editor();
    expect(html).toContain('Disconnected');
    expect(html).toContain('Retry');
    expect(html).toContain('aria-checked="true"');
    expect(html).toMatch(/type="submit"[^>]*disabled/);
  } finally {
    Object.assign(status, defaults);
  }
});

it('shows the default approval mode until the automation has its own', () => {
  expect(editor()).toMatch(/data-testid="mode-pill"[^>]*aria-haspopup="menu"/);
  expect(editor()).toContain('Yolo');
  const own = renderToStaticMarkup(createElement(Automations, { ...props, initial: { mode: 'ask' } }));
  expect(own).toContain('Ask all');
  expect(own).not.toContain('Yolo');
  for (const label of ['Read only', 'Open issues', 'Manual send']) expect(editor()).not.toContain(label);
});

it('wraps the schedule frequency control into two columns in a narrow editor', () => {
  const css = readFileSync(new URL('./automations.css', import.meta.url), 'utf8').replace(/\s/g, '');
  expect(css).toContain('.auto-tile>.seg.navigation{width:100%;}');
  expect(css).toMatch(
    /@containerautomation\(max-width:290px\)\{\.auto-tile>\.seg\.navigation\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/,
  );
});

it('opens the session a scheduled run started instead of offering to send it again', () => {
  const job = {
    ...automationDraft('visible', { name: 'Review' }),
    id: 'review',
    revision: 1,
    nextAt: 900_000,
  };
  const preview: AutomationRun = {
    id: 'run',
    job,
    at: 0,
    preview: true,
    status: 'ready',
    count: 0,
    context: '',
  };
  const action = vi.fn();
  const render = (run: AutomationRun) =>
    renderToStaticMarkup(
      createElement(AutomationRunView, {
        run,
        now: 0,
        access: { github: false, sentry: false, mcp: [] },
        onBack: action,
        onContinue: action,
        onOpenSession: action,
        onIntegrations: action,
      }),
    );
  const started = render({ ...preview, preview: false, sessionId: 'chat' });
  expect(started).toContain('Session started');
  expect(started).toContain('Open session');
  expect(started).not.toContain('Continue in chat');
  expect(render(preview)).toContain('Continue in chat');
  expect(render(preview)).not.toContain('Open session');
});
