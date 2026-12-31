import {
  type AutomationRun,
  automationRequest,
  type ParsedParams,
  type SessionSummary,
} from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';

export type CreateSession = (params: ParsedParams<'session.create'>) => Promise<SessionSummary>;

const WORKING = new Set<SessionSummary['state']>(['starting', 'running', 'waiting']);

/**
 * A due run becomes a normal session of its repository. Like a new chat, it gets its own worktree while
 * another session works in the repository.
 */
export function startAutomationSession(ctx: DaemonContext, create: CreateSession, run: AutomationRun) {
  const { job } = run;
  const { text, scope } = automationRequest(run);
  const busy = ctx.sessions
    .list({ repoId: job.repoId })
    .some((s) => s.origin !== 'subagent' && !s.archived && WORKING.has(s.state));
  return create({
    repoId: job.repoId,
    provider: job.provider,
    ...(job.backend ? { backend: job.backend } : {}),
    ...(job.model ? { model: job.model } : {}),
    ...(job.effort ? { effort: job.effort } : {}),
    ...(job.mode ? { mode: job.mode } : {}),
    connectorScope: scope,
    worktree: busy ? 'new' : 'main',
    title: job.name,
    prompt: text,
  });
}
