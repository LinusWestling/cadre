import { randomUUID } from 'node:crypto';
import {
  type Automation,
  type AutomationInput,
  type AutomationProposal,
  type AutomationRequestInput,
  type AutomationState,
  automationSourceAvailable,
  BACKEND_IDS,
  type Connector,
  cadence,
  canLaunchConnector,
  type ListAutomationsResult,
  proposedAutomation,
  resolveDefaultMode,
  type Settings,
} from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';

/** What the hub may do with automations: look, and leave a draft for the user. */
export interface AutomationAgentAccess {
  overview(repoId: string): Promise<ListAutomationsResult>;
  propose(
    session: { id: string; repoId: string },
    request: AutomationRequestInput,
  ): Promise<{ id: string; needs: string[] }>;
}

const SETUP =
  'A missing service: call add_connector, and the user enters its credentials in the review. access_off: the user opens Settings → Integrations, picks the server and turns on Automations. chats_only servers come with a plugin and cannot run in automations. GitHub and Sentry issue access is turned on in the same place. Sentry needs a read-only token there. A command-line tool the user is already signed in to, such as gh, needs no connection: put its commands in the prompt. Never ask for a credential in chat.';

const HOW_TO =
  'Ask in one message for everything the user has not said: how often, which weekday or day of the month, what time (local, see now), approval mode, and which agent (list_agents has providers, models and effort). Runs are unattended: in ask mode one waits at the first command that needs approval. mode default follows their settings. Name anything still missing from setup. source is optional: an MCP server by name, or a GitHub owner/repo or Sentry org/project whose open issues each run gets. A run knows nothing of this chat, so make the prompt complete: what to check, with which tools, what not to touch, what to report. Try commands such as gh here first.';

/** Drafts live in memory, one per chat, until the user answers or the chat is removed. */
export function automationProposals(ctx: DaemonContext) {
  const pending = new Map<string, AutomationProposal>();
  const list = () => [...pending.values()];
  const publish = () => ctx.bus.emit('automations.proposals', list());
  ctx.onStop.push(
    ctx.bus.onAny((topic, data) => {
      if (topic === 'session.removed' && pending.delete((data as { sessionId: string }).sessionId)) publish();
    }),
  );
  return {
    list,
    /** The user asked for a change in the chat: the new draft takes the old one's place. */
    put(sessionId: string, input: AutomationInput) {
      const id = randomUUID();
      pending.set(sessionId, { id, sessionId, input });
      publish();
      return id;
    },
    require: (id: string) =>
      list().find((p) => p.id === id) ??
      fail('conflict', 'This automation was changed or answered. Check the chat for the current one.'),
    remove(proposal: AutomationProposal) {
      if (pending.get(proposal.sessionId)?.id !== proposal.id) return;
      pending.delete(proposal.sessionId);
      publish();
    },
  };
}

/** The request as a draft, or a refusal the agent can act on. */
export function draftFor(repoId: string, request: AutomationRequestInput): AutomationInput {
  try {
    return proposedAutomation(repoId, request);
  } catch {
    const form = { mcp: 'a server name', github: 'owner/repo', sentry: 'org/project' };
    const { source } = request;
    return fail('bad_request', source ? `source.name must be ${form[source.kind]}.` : 'Invalid automation.');
  }
}

/** What the user has to do before this source works, in words the agent can pass on. */
export function missingSetup(
  source: AutomationInput['source'],
  access: AutomationState['access'],
  connectors: readonly Connector[],
): string[] {
  if (automationSourceAvailable(source, access)) return [];
  switch (source.kind) {
    case 'github':
      return ['Turn on GitHub issue reads in the review or in Settings → Integrations.'];
    case 'sentry':
      return ['Connect Sentry with a read-only token in the review or in Settings → Integrations.'];
    case 'mcp': {
      const found = connectors.find((c) => c.name === source.name);
      if (!found) return [`Connect ${source.name} first (add_connector).`];
      if (found.plugin) return [`${source.name} comes with a plugin and works in chats only.`];
      return [`Turn on Automations for ${source.name} in Settings → Integrations.`];
    }
    default:
      return [];
  }
}

export function automationOverview(
  repoId: string,
  { jobs, access }: Pick<AutomationState, 'jobs' | 'access'>,
  connectors: readonly Connector[],
  settings: Settings,
): ListAutomationsResult {
  const problem = (job: Automation) => missingSetup(job.source, access, connectors)[0];
  return {
    now: new Date().toString(),
    default_mode: settings.defaultMode,
    default_mode_by_backend: Object.fromEntries(
      BACKEND_IDS.map((id) => [id, resolveDefaultMode(settings, id)] as const).filter(
        ([, mode]) => mode !== settings.defaultMode,
      ),
    ),
    automations: jobs
      .filter((job) => job.repoId === repoId)
      .map((job) => ({
        name: job.name,
        schedule: cadence(job.schedule),
        provider: job.provider,
        enabled: job.enabled,
        ...(problem(job) ? { problem: problem(job) } : {}),
      })),
    issue_access: { github: access.github, sentry: access.sentry },
    connections: connectors.map((c) => ({
      name: c.name,
      status: c.plugin ? 'chats_only' : canLaunchConnector(c, 'automation') ? 'ready' : 'access_off',
    })),
    setup: SETUP,
    how_to: HOW_TO,
  };
}
