import {
  type Automation,
  type AutomationInput,
  type AutomationRun,
  type Connector,
  canLaunchConnector,
} from '@aieditor/shared';

export interface AutomationData {
  jobs: Automation[];
  runs: AutomationRun[];
}

type LegacySource =
  | { kind: 'none' }
  | { kind: 'mcp'; name: string }
  | { kind: 'github' | 'sentry'; project: string };
type LegacyJob = Omit<Automation, 'integration'> & { source?: LegacySource; notify?: unknown };
interface LegacyRun {
  id: string;
  at: number;
  job: { id: string };
  preview: boolean;
  status: 'ready' | 'failed';
  context: string;
  sessionId?: string;
}

const HOSTS = { github: 'api.githubcopilot.com', sentry: 'mcp.sentry.dev' } as const;
const READS = {
  github: (project: string) => `Look at the open issues in the GitHub repository ${project}.`,
  sentry: (project: string) => `Look at the unresolved issues in the Sentry project ${project}.`,
};

/** The server that replaces the issue reads Cadre used to do itself. */
function serverFor(kind: 'github' | 'sentry', connectors: readonly Connector[]) {
  return connectors.find(
    (c) => URL.parse(c.url ?? '')?.hostname === HOSTS[kind] || c.name.toLowerCase() === kind,
  )?.name;
}

function upgradeJob({ source, notify: _notify, ...job }: LegacyJob, connectors: readonly Connector[]) {
  if (!source || source.kind === 'none') return job;
  if (source.kind === 'mcp') return { ...job, integration: source.name };
  const { kind, project } = source;
  // GitHub was read with the gh command, which a run can still use. Sentry needs its server.
  const integration = serverFor(kind, connectors) ?? (kind === 'sentry' ? kind : undefined);
  return {
    ...job,
    prompt: `${job.prompt}\n\n${READS[kind](project)}`,
    ...(integration ? { integration } : {}),
  };
}

/** Files from before D130 hold a source and its project on every job, issue-read access and previews. */
export function upgradeAutomations(
  saved: { jobs?: unknown[]; runs?: unknown[] },
  connectors: readonly Connector[],
): AutomationData {
  const jobs = (saved.jobs ?? []) as (LegacyJob | Automation)[];
  const runs = (saved.runs ?? []) as (LegacyRun | AutomationRun)[];
  return {
    jobs: jobs.map((job) => ('source' in job || 'notify' in job ? upgradeJob(job, connectors) : job)),
    runs: runs.flatMap((run): AutomationRun[] => {
      if (!('job' in run)) return [run];
      const { id, at, sessionId } = run;
      const base = { id, at, automationId: run.job.id };
      if (sessionId) return [{ ...base, status: 'started', sessionId }];
      if (run.preview) return [];
      return [
        { ...base, status: 'failed', problem: run.status === 'failed' ? run.context : 'It never started.' },
      ];
    }),
  };
}

/** What is wrong with the picked server, in words for the user; undefined when a run can use it. */
export function integrationProblem(
  { integration }: Pick<AutomationInput, 'integration'>,
  connectors: readonly Connector[],
) {
  if (!integration) return;
  const server = connectors.find((c) => c.name === integration);
  if (!server) return `${integration} is not connected.`;
  if (!server.enabled) return `${integration} is off.`;
  // The same rule as at launch: a server that would be skipped there must not look usable here.
  return canLaunchConnector(server) ? undefined : `${integration} cannot start. Check its command.`;
}
