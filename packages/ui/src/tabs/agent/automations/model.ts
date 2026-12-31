import {
  type AgentBackendInfo,
  type ApprovalMode,
  type Automation,
  type AutomationInput,
  type AutomationRun,
  type AutomationState,
  type Connector,
  cadence,
  modelLabel,
  nextAutomationTime,
  PROVIDERS,
  type RecentRepo,
  automationSourceAvailable as sourceAvailable,
  WEEKDAYS,
} from '@aieditor/shared';

import { connectorCatalog, endpointEntry } from '../../../domains/connectors/catalog.ts';

export { cadence, sourceAvailable, WEEKDAYS };

type Source = AutomationInput['source'];
type Schedule = AutomationInput['schedule'];

export const NOTIFICATIONS = { findings: 'Issues or errors', always: 'Every run', never: 'Never' } as const;

export const sources = {
  none: { label: 'None', icon: 'clock' },
  github: {
    label: 'GitHub',
    icon: 'branch',
    field: 'GitHub repository',
    placeholder: 'owner/repo',
    detail: 'Repository',
  },
  sentry: {
    label: 'Sentry',
    icon: 'warn',
    field: 'Sentry project',
    placeholder: 'org/project',
    detail: 'Project',
  },
  mcp: { label: 'MCP', icon: 'gauge' },
} as const satisfies Record<
  Source['kind'],
  { label: string; icon: string; field?: string; placeholder?: string; detail?: string }
>;

const brands = [...connectorCatalog.map((entry) => entry.name), 'Slack', 'Discord'];
function connectorBrand(name: string) {
  const words = name.toLowerCase().split(/[-_]/);
  return brands.find((brand) => words.includes(brand.toLowerCase()));
}

export function sourceBrand(source: Source) {
  return source.kind === 'mcp' ? connectorBrand(source.name) : sources[source.kind].label;
}

export function sourceName(source: Source) {
  if (source.kind !== 'mcp') return sources[source.kind].label;
  const brand = connectorBrand(source.name);
  return brand && brand.toLowerCase() === source.name.toLowerCase() ? brand : source.name || 'MCP';
}

export function issueSource(source: Source): source is Extract<Source, { project: string }> {
  return 'project' in source;
}

export function canContinue(run: AutomationRun, access: AutomationState['access']) {
  return (
    run.status === 'ready' &&
    !run.sessionId &&
    (run.job.source.kind !== 'mcp' || sourceAvailable(run.job.source, access))
  );
}

/** Servers the editor lists: those the user connected (a plugin's are for chats) and those already granted. */
export function connectorChoices(
  connectors: readonly Pick<Connector, 'name' | 'plugin'>[] | undefined,
  access: AutomationState['access'],
) {
  return [...new Set([...(connectors ?? []).filter((c) => !c.plugin).map((c) => c.name), ...access.mcp])];
}

export function agentLabel(job: Pick<AutomationInput, 'provider' | 'model' | 'effort'>) {
  return [PROVIDERS[job.provider].label, job.model && modelLabel(job.model, undefined), job.effort]
    .filter(Boolean)
    .join(' · ');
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

type Template = { name: string; prompt: string; kind: Schedule['kind']; source: Source };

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
] as const satisfies readonly Template[];

export function applyTemplate(
  draft: AutomationInput,
  template: Template,
  connectors: string[],
  installed: readonly Pick<Connector, 'name' | 'url'>[] = [],
) {
  const { name, prompt, source, kind } = template;
  const matches =
    source.kind === 'mcp'
      ? connectors.filter((name) => {
          const url = installed.find((c) => c.name === name)?.url;
          const provider =
            endpointEntry(url)?.id ?? connectorBrand(name)?.toLowerCase() ?? name.toLowerCase();
          return provider === source.name.toLowerCase();
        })
      : [];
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
        ? { kind: 'mcp' as const, name: matches.length === 1 ? matches[0]! : '' }
        : source,
    schedule: { kind, hours: 6, time: '08:00', day: 1 },
  };
}

/** A mode the newly picked agent lacks falls back to the default instead of failing every run. */
export function supportedMode(
  mode: ApprovalMode | undefined,
  info: Pick<AgentBackendInfo, 'modes'> | undefined,
) {
  return info?.modes.find((row) => row.mode === mode)?.native === null ? undefined : mode;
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
  return run.preview ? 'Run preview' : run.sessionId ? 'Session started' : 'Prompt prepared';
}

/** A response may finish after the user left and reopened the same record. */
export function finishOnOrigin<T>(screen: T, origin: T, destination: T) {
  return screen === origin ? destination : screen;
}
