import type { Automation, AutomationInput, AutomationProposal, Connector } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { AutomationOffer } from './AutomationOffer.tsx';

const input: AutomationInput = {
  name: 'Weekly security check',
  prompt: 'List the open alerts.\nChange nothing.',
  repoId: 'repo',
  provider: 'codex',
  model: 'gpt-5',
  effort: 'high',
  enabled: true,
  schedule: { kind: 'weekly', hours: 6, time: '08:00', day: 1 },
};
const state = {
  proposal: undefined as AutomationProposal | undefined,
  connectors: undefined as Connector[] | undefined,
};
vi.mock('../../../domains/agents/data.ts', () => ({
  useAgents: () => ({ agents: [] }),
  useModels: () => [],
}));
vi.mock('../../../domains/settings/data.ts', () => ({ useDefaultMode: () => 'accept-edits' }));
vi.mock('../../../domains/connectors/data.ts', () => ({
  useConnectors: () => ({ connectors: state.connectors }),
  useTurnOn: () => [() => {}, false],
}));
vi.mock('../../../domains/connectors/IntegrationSetup.tsx', () => ({ IntegrationSetup: () => null }));
vi.mock('../../../state/app.tsx', () => ({
  useApp: () => ({
    repos: [{ id: 'repo' }],
    labelOf: () => 'storefront',
    toast: () => {},
    appearance: {},
  }),
}));
vi.mock('../../../state/appearance.ts', () => ({ appearanceStyle: () => ({}) }));
vi.mock('../../../domains/automations/data.ts', () => ({
  useAutomationProposal: (sessionId: string) => ({
    proposal: state.proposal?.sessionId === sessionId ? state.proposal : undefined,
    dismissing: false,
  }),
  useCreateProposal: () => ({ busy: false, error: null }),
  useAutomations: () => ({ jobs: [] as Automation[], loaded: true }),
}));

const render = (patch: Partial<AutomationInput> = {}, sessionId = 'chat') => {
  state.proposal = { id: 'one', sessionId: 'chat', input: { ...input, ...patch } };
  return renderToStaticMarkup(createElement(AutomationOffer, { sessionId }));
};
const createButton = (html: string) => /<button[^>]*btn sm pri[^>]*>/.exec(html)?.[0] ?? '';
const posthog = (enabled: boolean): Connector => ({
  name: 'posthog',
  enabled,
  transport: 'http',
  url: 'https://mcp.posthog.com/mcp',
  env: [],
  headers: [],
});
beforeEach(() => {
  state.connectors = [];
});

it('shows every choice and the whole prompt before anything is created', () => {
  const html = render({ mode: 'yolo' });
  for (const text of [
    'Weekly security check',
    'Mondays at 08:00',
    'high',
    'Yolo',
    'storefront',
    'List the open alerts.',
    'Change nothing.',
  ])
    expect(html).toContain(text);
  expect(createButton(html)).not.toContain('disabled');
  expect(render()).toContain('Accept edits (default)');
});

it('appears only in the chat it came from', () => {
  expect(render({}, 'other')).toBe('');
});

it('says what its integration still needs, and lets Create ask for it', () => {
  expect(render({ integration: 'posthog' })).toContain('PostHog · Connect');
  state.connectors = [posthog(false)];
  const off = render({ integration: 'posthog' });
  expect(off).toContain('PostHog · Turn on');
  expect(createButton(off)).not.toContain('disabled');
  state.connectors = [posthog(true)];
  expect(render({ integration: 'posthog' })).not.toContain('Turn on');
});

it('cannot be created before it is known which integrations there are', () => {
  state.connectors = undefined;
  expect(createButton(render({ integration: 'posthog' }))).toContain('disabled');
});
