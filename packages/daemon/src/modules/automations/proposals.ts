import { randomUUID } from 'node:crypto';
import {
  type Automation,
  type AutomationInput,
  type AutomationProposal,
  type AutomationRequestInput,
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
  'A missing integration: call add_connector, and the user enters its key in the review. off: the user turns it on, and key_rejected: the user enters a new key, both in the draft or in Settings → Integrations. A command-line tool the user is already signed in to, such as gh, needs no integration: put its commands in the prompt. Never ask for a credential in chat.';

const HOW_TO =
  'Ask in one message for everything the user has not said: how often, which weekday or day of the month, what time (local, see now), approval mode, and which agent (list_agents has providers, models and effort). Runs are unattended: in ask mode one waits at the first command that needs approval. mode default follows their settings. Name anything still missing from setup. integration is optional: the one server the work is about, by name. A run can still use the others that are ready. A run knows nothing of this chat, so make the prompt complete: what to check, in which project, with which tools, what not to touch, what to report. Try commands such as gh here first.';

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
    return fail('bad_request', 'Invalid automation.');
  }
}

const statusOf = (c: Connector) =>
  !canLaunchConnector(c) ? 'off' : c.keyRejected ? 'key_rejected' : 'ready';

/** What the user has to do before this server works, in words the agent can pass on. */
export function missingSetup(integration: string | undefined, connectors: readonly Connector[]): string[] {
  if (!integration) return [];
  const found = connectors.find((c) => c.name === integration);
  if (!found) return [`Connect ${integration} first (add_connector).`];
  switch (statusOf(found)) {
    case 'off':
      return [`Turn on ${integration} in the draft or in Settings → Integrations.`];
    case 'key_rejected':
      return [`Enter a new key for ${integration} in the draft or in Settings → Integrations.`];
    default:
      return [];
  }
}

export function automationOverview(
  repoId: string,
  jobs: readonly Automation[],
  connectors: readonly Connector[],
  settings: Settings,
): ListAutomationsResult {
  const problem = (job: Automation) => missingSetup(job.integration, connectors)[0];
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
    integrations: connectors.map((c) => ({ name: c.name, status: statusOf(c) })),
    setup: SETUP,
    how_to: HOW_TO,
  };
}
