import { type Automation, type AutomationRun, nextAutomationTime } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  applyTemplate,
  automationDraft,
  canContinue,
  changeScheduleKind,
  draftNextTime,
  finishOnOrigin,
  inVisibleRepos,
  runTitle,
  sourceName,
  stepHours,
  supportedMode,
  templates,
} from './model.ts';

describe('automation editor', () => {
  it('fills all four presets and resolves the installed PostHog connection', () => {
    const draft = automationDraft('storefront', { provider: 'claude' });
    const presets = templates.map((template) => applyTemplate(draft, template, ['PostHog-prod']));
    expect(presets.map(({ schedule }) => schedule.kind)).toEqual(['interval', 'monthly', 'daily', 'weekly']);
    expect(presets.map(({ notify }) => notify)).toEqual(['findings', 'always', 'findings', 'always']);
    expect(presets.map(({ source }) => source)).toEqual([
      { kind: 'sentry', project: '' },
      { kind: 'mcp', name: 'PostHog-prod' },
      { kind: 'github', project: '' },
      { kind: 'none' },
    ]);
    for (const preset of presets) {
      expect(preset.prompt.length).toBeGreaterThan(35);
      expect(preset.repoId).toBe('storefront');
      expect(preset.provider).toBe('claude');
    }
  });

  it('distinguishes multiple PostHog connections and requires a choice', () => {
    const names = ['posthog-prod', 'posthog-test'];
    expect(names.map((name) => sourceName({ kind: 'mcp', name }))).toEqual(names);
    const draft = applyTemplate(automationDraft('store'), templates[1], names);
    expect(draft.source).toEqual({ kind: 'mcp', name: '' });
  });

  it('keeps the existing deadline when editing a running interval', () => {
    const schedule = changeScheduleKind(automationDraft('store').schedule, 'interval');
    const saved = { ...automationDraft('store'), id: 'job', revision: 2, schedule, nextAt: 120000 };
    expect(draftNextTime(schedule, 60000, saved)).toBe(saved.nextAt);
    expect(draftNextTime({ ...schedule, hours: 2 }, 60000, saved)).toBe(7260000);
    expect(draftNextTime(schedule, 60000, { ...saved, enabled: false })).toBe(21660000);
  });

  it('uses the shared clock calculation and handles empty or out-of-range hours', () => {
    const now = new Date(2026, 11, 30, 12).getTime();
    const weekly = automationDraft('storefront').schedule;
    const monthly = { ...changeScheduleKind(weekly, 'monthly'), day: 28 };
    const interval = changeScheduleKind(weekly, 'interval');
    expect(draftNextTime(weekly, now)).toBe(nextAutomationTime(weekly, now));
    expect(draftNextTime(monthly, now)).toBe(nextAutomationTime(monthly, now));
    expect(draftNextTime(interval, now)).toBe(now + 6 * 3_600_000);
    expect(draftNextTime({ ...interval, hours: 0 }, now)).toBeNull();
    expect(draftNextTime({ ...interval, hours: 721 }, now)).toBeNull();
    expect(draftNextTime({ ...monthly, time: '' }, now)).toBeNull();
    expect(stepHours(1, -1)).toBe(1);
    expect(stepHours(720, 1)).toBe(720);
    expect(changeScheduleKind({ ...monthly, time: '' }, 'interval').time).toBe('08:00');
  });
});

describe('automation run navigation', () => {
  const job: Automation = {
    ...automationDraft('storefront', {
      source: { kind: 'sentry', project: 'shop/web' },
      name: 'Production issues',
    }),
    id: 'automation',
    revision: 1,
    nextAt: 1,
  };
  const run: AutomationRun = {
    job,
    id: 'run',
    at: 1,
    preview: false,
    count: 2,
    context: 'WEB-1 · Checkout crash\nWEB-2 · Session expiry',
    status: 'ready',
  };

  it('uses actual issue counts and preserves access to issues already collected', () => {
    const access = { github: false, sentry: false, mcp: [] };
    expect(runTitle(run)).toBe('2 open issues');
    expect(runTitle({ ...run, count: 1 })).toBe('1 open issue');
    expect(canContinue(run, access)).toBe(true);
    expect(canContinue({ ...run, status: 'failed' }, access)).toBe(false);
  });

  it('requires current MCP access before continuing in chat', () => {
    const mcpRun: AutomationRun = { ...run, job: { ...job, source: { kind: 'mcp', name: 'posthog' } } };
    expect(canContinue(mcpRun, { github: false, sentry: false, mcp: [] })).toBe(false);
    expect(canContinue(mcpRun, { github: false, sentry: false, mcp: ['posthog'] })).toBe(true);
  });

  it('filters a historical run when its repository is hidden or missing', () => {
    const hidden = { ...run, job: { ...job, repoId: 'private' } };
    expect(inVisibleRepos([run, hidden], [{ id: 'storefront' }], (item) => item.job.repoId)).toEqual([run]);
  });

  it('discards a delayed preview after leaving and reopening the same automation', async () => {
    const origin = { kind: 'detail', id: job.id };
    const reopened = { ...origin };
    const destination = { kind: 'run', id: run.id };
    const reply = Promise.resolve(destination);
    expect(finishOnOrigin(reopened, origin, await reply)).toBe(reopened);
    expect(finishOnOrigin(origin, origin, await reply)).toBe(destination);
  });
});

it('matches a template by its own provider and keeps the configured name for grants', () => {
  const source = { kind: 'mcp' as const, name: 'sentry' };
  const template = { ...templates[1], source };
  const draft = automationDraft('store');
  expect(applyTemplate(draft, template, ['posthog', 'sentry-prod']).source).toEqual({
    kind: 'mcp',
    name: 'sentry-prod',
  });
  expect(applyTemplate(draft, template, ['posthog']).source).toEqual({ kind: 'mcp', name: '' });
  expect(
    applyTemplate(
      draft,
      templates[1],
      ['analytics'],
      [{ name: 'analytics', url: 'https://mcp.posthog.com/mcp' }],
    ).source,
  ).toEqual({ kind: 'mcp', name: 'analytics' });
  expect(
    applyTemplate(draft, templates[1], ['posthog'], [{ name: 'posthog', url: 'https://mcp.sentry.dev/mcp' }])
      .source,
  ).toEqual({ kind: 'mcp', name: '' });
});

it('drops a mode the newly picked agent lacks and keeps one it has', () => {
  const info = {
    modes: [
      { mode: 'ask' as const, native: 'default' },
      { mode: 'yolo' as const, native: null },
    ],
  };
  expect(supportedMode('yolo', info)).toBeUndefined();
  expect(supportedMode('ask', info)).toBe('ask');
  expect(supportedMode('yolo', undefined)).toBe('yolo');
});
