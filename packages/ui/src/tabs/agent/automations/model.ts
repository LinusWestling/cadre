import {
  type Automation,
  type AutomationInput,
  type AutomationRun,
  type AutomationState,
  nextAutomationTime,
  type RecentRepo,
} from '@aieditor/shared';

type Source = AutomationInput['source'];
type Schedule = AutomationInput['schedule'];

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const NOTIFICATIONS = { findings: 'Issues or errors', always: 'Every run', never: 'Never' } as const;

export const sourceNames = { none: 'None', github: 'GitHub', sentry: 'Sentry', mcp: 'MCP' } as const;

export function connectorBrand(name: string) {
  return ['PostHog', 'GitHub', 'Sentry', 'Slack', 'Discord'].find((brand) =>
    name.toLowerCase().split(/[-_]/).includes(brand.toLowerCase()),
  );
}

export function sourceName(source: Source) {
  if (source.kind !== 'mcp') return sourceNames[source.kind];
  const brand = connectorBrand(source.name);
  return brand && brand.toLowerCase() === source.name.toLowerCase() ? brand : source.name || 'MCP';
}

export function issueSource(source: Source): source is { kind: 'github' | 'sentry'; project: string } {
  return source.kind === 'github' || source.kind === 'sentry';
}

export function sourceAvailable(source: Source, access: AutomationState['access']) {
  if (source.kind === 'none') return true;
  if (source.kind === 'mcp') return access.mcp.includes(source.name);
  return access[source.kind];
}

export function canContinue(run: AutomationRun, access: AutomationState['access']) {
  return run.status === 'ready' && (run.job.source.kind !== 'mcp' || sourceAvailable(run.job.source, access));
}

export function currentRepoId(
  repos: readonly Pick<RecentRepo, 'id'>[],
  ...preferred: (string | undefined)[]
) {
  return preferred.find((id) => repos.some((repo) => repo.id === id)) ?? repos[0]?.id ?? '';
}

export function inVisibleRepos<T>(
  items: readonly T[],
  repos: readonly Pick<RecentRepo, 'id'>[],
  idOf: (item: T) => string,
) {
  const ids = new Set(repos.map((repo) => repo.id));
  return items.filter((item) => ids.has(idOf(item)));
}

export function automationDraft(repoId: string, initial?: Partial<AutomationInput>): AutomationInput {
  return {
    name: '',
    prompt: '',
    provider: 'codex',
    enabled: true,
    schedule: { kind: 'weekly', hours: 6, time: '08:00', day: 1 },
    notify: initial?.source && issueSource(initial.source) ? 'findings' : 'always',
    source: { kind: 'none' },
    ...initial,
    repoId,
  };
}

export function automationFields({ id: _id, revision: _revision, nextAt: _nextAt, ...fields }: Automation) {
  return fields;
}

export const templates = [
  {
    name: 'Review production errors',
    prompt:
      'Group open issues by cause. Flag regressions affecting multiple customers and identify the likely code paths.',
    kind: 'interval',
    source: { kind: 'sentry', project: '' },
  },
  {
    name: 'Monthly product insights',
    prompt:
      'Compare activation and checkout completion with last month. Use only aggregate funnel metrics. Suggest one experiment for the largest drop.',
    kind: 'monthly',
    source: { kind: 'mcp', name: 'posthog' },
  },
  {
    name: 'Triage GitHub issues',
    prompt:
      'Group open issues by priority, flag duplicates and suggest the next step for each. Leave all replies as drafts.',
    kind: 'daily',
    source: { kind: 'github', project: '' },
  },
  {
    name: 'Weekly code review',
    prompt: 'Review changes since last Monday. Summarize risky changes and gaps in test coverage.',
    kind: 'weekly',
    source: { kind: 'none' },
  },
] as const satisfies readonly {
  name: string;
  prompt: string;
  kind: Schedule['kind'];
  source: Source;
}[];

export function applyTemplate(
  draft: AutomationInput,
  template: (typeof templates)[number],
  connectors: string[],
) {
  const { name, prompt, source, kind } = template;
  const posthog = connectors.filter((connector) => connectorBrand(connector) === 'PostHog');
  return {
    ...draft,
    name,
    prompt,
    notify:
      draft.notify === 'never'
        ? draft.notify
        : issueSource(source)
          ? ('findings' as const)
          : ('always' as const),
    source:
      source.kind === 'mcp'
        ? { kind: 'mcp' as const, name: posthog.length === 1 ? posthog[0]! : '' }
        : source,
    schedule: { kind, hours: 6, time: '08:00', day: 1 },
  };
}

export function cadence(s: Schedule) {
  switch (s.kind) {
    case 'interval':
      return s.hours === 1 ? 'Every hour' : `Every ${s.hours} hours`;
    case 'daily':
      return `Daily at ${s.time}`;
    case 'weekly':
      return `${WEEKDAYS[s.day - 1]} at ${s.time}`;
    case 'monthly':
      return `Monthly on day ${s.day} at ${s.time}`;
  }
}

export function changeScheduleKind(schedule: Schedule, kind: Schedule['kind']): Schedule {
  if (schedule.kind === kind) return schedule;
  return { kind, day: 1, hours: stepHours(schedule.hours, 0), time: schedule.time || '08:00' };
}

export function stepHours(hours: number, step: number) {
  return Math.min(720, Math.max(1, hours + step));
}

export function draftNextTime(schedule: Schedule, now: number, existing?: Automation) {
  if (schedule.kind === 'interval') {
    if (!Number.isInteger(schedule.hours) || schedule.hours < 1 || schedule.hours > 720) return null;
  } else if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time)) {
    return null;
  }
  return nextAutomationTime(schedule, now, existing);
}

const DAY_FORMAT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function displayTime(at: number, now: number) {
  const date = new Date(at);
  const today = new Date(now);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const day =
    date.toDateString() === today.toDateString()
      ? 'Today'
      : date.toDateString() === tomorrow.toDateString()
        ? 'Tomorrow'
        : DAY_FORMAT.format(date);
  return `${day} · ${TIME_FORMAT.format(date)}`;
}

export function runTitle(run: AutomationRun, detailed = false) {
  if (run.status === 'failed') return run.preview ? 'Preview failed' : 'Run failed';
  if (run.preview && !detailed) return 'Preview';
  if (issueSource(run.job.source)) {
    if (!run.count) return 'No open issues';
    return `${run.count} open ${run.count === 1 ? 'issue' : 'issues'}`;
  }
  return run.preview ? 'Run preview' : 'Prompt prepared';
}

/** A response may finish after the user left and reopened the same record. */
export function finishOnOrigin<T>(screen: T, origin: T, destination: T) {
  return screen === origin ? destination : screen;
}
