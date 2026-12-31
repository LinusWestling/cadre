import type { AutomationInput, AutomationProposal } from '@aieditor/shared';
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
  notify: 'always',
  source: { kind: 'none' },
};
const state = {
  proposal: undefined as AutomationProposal | undefined,
  mcp: [] as string[],
};
vi.mock('../../../domains/agents/data.ts', () => ({
  useAgents: () => ({ agents: [] }),
  useModels: () => [],
}));
vi.mock('../../../domains/settings/data.ts', () => ({ useDefaultMode: () => 'accept-edits' }));
vi.mock('../../../domains/connectors/data.ts', () => ({ useConnectors: () => ({ connectors: [] }) }));
vi.mock('../../../state/app.tsx', () => ({ useApp: () => ({ repos: [], labelOf: () => '' }) }));
vi.mock('../../../domains/automations/data.ts', () => ({
  useAutomationProposal: (sessionId: string) => ({
    proposal: state.proposal?.sessionId === sessionId ? state.proposal : undefined,
    answering: false,
  }),
  useAutomations: () => ({
    access: { github: false, sentry: false, mcp: state.mcp },
    loaded: true,
    confirmed: true,
    busy: false,
    error: null,
  }),
}));

const render = (patch: Partial<AutomationInput> = {}, sessionId = 'chat') => {
  state.proposal = { id: 'one', sessionId: 'chat', input: { ...input, ...patch } };
  return renderToStaticMarkup(createElement(AutomationOffer, { sessionId }));
};
const createButton = (html: string) => /<button[^>]*btn sm pri[^>]*>/.exec(html)?.[0] ?? '';
beforeEach(() => {
  state.mcp = [];
});

it('shows every choice and the whole prompt before anything is created', () => {
  const html = render({ mode: 'yolo' });
  for (const text of [
    'Weekly security check',
    'Monday at 08:00',
    'high',
    'Yolo',
    'Every run',
    'Change nothing.',
  ])
    expect(html).toContain(text);
  expect(createButton(html)).not.toContain('disabled');
  expect(render()).toContain('Your default (Accept edits)');
});

it('appears only in the chat it came from', () => {
  expect(render({}, 'other')).toBe('');
});

it('cannot be created until its connection is ready', () => {
  const source = { kind: 'mcp' as const, name: 'posthog' };
  const off = render({ source });
  expect(off).toContain('Manage access');
  expect(createButton(off)).toContain('disabled');
  state.mcp = ['posthog'];
  expect(createButton(render({ source }))).not.toContain('disabled');
});
