import type { Automation, AutomationRun, Connector, SessionSummary } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Automations } from './Automations.tsx';
import { draftOf } from './model.ts';
import { keepDraft } from './unsaved.ts';

vi.mock('../../../domains/agents/data.ts', () => ({ useModels: () => [] }));
vi.mock('../../../domains/settings/data.ts', () => ({
  useDefaultMode: () => 'yolo',
  useSettings: () => ({ settings: undefined }),
}));
vi.mock('../../../domains/connectors/data.ts', () => ({
  useConnectors: () => ({ connectors: state.connectors }),
  useTurnOn: () => [() => {}, false],
}));
vi.mock('../../../domains/connectors/IntegrationSetup.tsx', () => ({ IntegrationSetup: () => null }));
vi.mock('../../../state/appearance.ts', () => ({ appearanceStyle: () => ({}) }));
vi.mock('../../../state/app.tsx', () => ({
  useApp: () => ({
    repos: [
      { id: 'hidden', name: 'Private repository', hidden: true },
      { id: 'visible', name: 'Storefront' },
    ],
    repo: { id: 'hidden' },
    labelOf: (repo: { name: string }) => repo.name,
    toast: () => {},
    appearance: {},
  }),
}));
vi.mock('../../../domains/automations/data.ts', () => ({
  useSaveAutomation: () => ({ busy: false, error: null }),
  useAutomations: () => ({
    ...state,
    retry: () => {},
    removing: false,
    on: (job: Automation) => job.enabled,
  }),
}));

const HOUR = 3_600_000;
const job = (patch: Partial<Automation> = {}): Automation => ({
  id: 'triage',
  revision: 1,
  nextAt: Date.now() + 5 * HOUR,
  name: 'Issue triage',
  prompt: 'Look at new crashes in PostHog.',
  repoId: 'visible',
  provider: 'claude',
  enabled: true,
  schedule: { kind: 'daily', hours: 6, time: '08:00', day: 1 },
  integration: 'posthog',
  ...patch,
});
const run = (patch: Partial<AutomationRun>): AutomationRun => ({
  id: 'run',
  automationId: 'triage',
  at: Date.now() - HOUR,
  status: 'started',
  ...patch,
});
const posthog = { name: 'posthog', enabled: true, transport: 'http', url: 'https://mcp.posthog.com/mcp' };
const empty = {
  jobs: [] as Automation[],
  runs: [] as AutomationRun[],
  loaded: true,
  error: null as string | null,
  connectors: [posthog] as Connector[],
};
const state = { ...empty };
const render = (sessions: Partial<SessionSummary>[] = []) =>
  renderToStaticMarkup(
    createElement(Automations, {
      agents: [],
      sessions: sessions as SessionSummary[],
      onOpenSession: vi.fn(),
    }),
  );

beforeEach(() => {
  Object.assign(state, empty);
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
});
afterEach(() => {
  vi.unstubAllGlobals();
  keepDraft(undefined);
});

describe('the first automation', () => {
  it('starts with the question, in a repository the user can see', () => {
    const html = render();
    expect(html).toContain('What should happen while you’re away?');
    expect(html).toContain('aria-label="Repository: Storefront"');
    expect(html).not.toContain('Private repository');
  });

  it('has no system pickers, and says Yolo in one word', () => {
    const html = render();
    expect(html).toContain('aria-label="How often: ');
    expect(html).not.toMatch(/<select|type="time"/);
    expect(html).toContain('<span>Yolo</span>');
    expect(html).not.toContain('no tool approvals');
  });

  it('waits until it is known whether there are any', () => {
    state.loaded = false;
    expect(render()).not.toContain('What should happen');
    state.error = 'Disconnected';
    expect(render()).toContain('Disconnected');
  });
});

describe('the list', () => {
  it('leaves out automations of hidden repositories', () => {
    state.jobs = [job(), job({ id: 'other', name: 'Secret job', repoId: 'hidden' })];
    const html = render();
    expect(html).toContain('Storefront');
    expect(html).toContain('Issue triage');
    expect(html).not.toContain('Secret job');
  });

  it('says when it runs next, or that it is paused', () => {
    state.jobs = [job()];
    expect(render()).toContain('in 5 h');
    state.jobs = [job({ enabled: false })];
    expect(render()).toContain('Paused');
  });

  it('puts what needs the user before the next run, from the newest run only', () => {
    state.jobs = [job()];
    state.runs = [
      run({ id: 'old', at: 1, status: 'failed' }),
      run({ id: 'new', sessionId: 'chat' }),
      run({ id: 'older', at: 0, status: 'failed' }),
    ];
    expect(render([{ id: 'chat', state: 'waiting' }])).toContain('Needs your approval');
    const finished = render([{ id: 'chat', state: 'idle' }]);
    expect(finished).toContain('Finished');
    expect(finished).toContain('Next in 5 h');
    expect(finished).not.toContain('Did not start');
  });

  it('keeps the archived session reachable beside the next run', () => {
    const at = new Date().setHours(8, 0, 0, 0);
    state.jobs = [job()];
    state.runs = [run({ at, sessionId: 'chat' })];
    const html = render([{ id: 'chat', state: 'done', archived: true }]);
    expect(html).toContain('Archived');
    expect(html).toContain('Today 08:00');
    expect(html).toContain('Open session for Issue triage');
    expect(html).toContain('Next in 5 h');
  });

  it('has no stale link when a session disappears and a schedule is paused', () => {
    state.jobs = [job({ enabled: false })];
    state.runs = [run({ sessionId: 'removed' })];
    const html = render();
    expect(html).toContain('Session unavailable');
    expect(html).not.toContain('Open session for');
    expect(html).toContain('Paused');
  });

  it('stays, with a retry, when a refresh fails', () => {
    state.jobs = [job()];
    state.error = 'Disconnected';
    const html = render();
    expect(html).toContain('Disconnected');
    expect(html).toContain('Retry');
    expect(html).toContain('Issue triage');
  });
});

describe('an automation’s page', () => {
  const open = (edited: Partial<Automation> = { prompt: 'Something else.' }) => {
    const base = job();
    keepDraft({ draft: { ...draftOf(base), ...edited }, base });
    return render([{ id: 'chat', state: 'waiting' }]);
  };

  it('comes back to the text that was left there', () => {
    state.jobs = [job()];
    const html = open();
    expect(html).toContain('Something else.');
    expect(html).toContain('Unsaved changes');
    // It would run what is saved, not what is on screen.
    expect(/<button[^>]*title="Save your changes first"[^>]*>/.exec(html)?.[0]).toContain('disabled');
  });

  it('says why a run did not start and offers what would help', () => {
    state.jobs = [job()];
    state.runs = [run({ status: 'failed', problem: 'PostHog refused its key.' })];
    expect(open()).toContain('PostHog refused its key.');
    expect(open()).toContain('Run again');
    state.connectors = [{ ...posthog, keyRejected: true } as Connector];
    expect(open()).toContain('>Fix<');
  });

  it('says so when it was deleted meanwhile', () => {
    expect(open()).toContain('This automation was deleted.');
  });
});
