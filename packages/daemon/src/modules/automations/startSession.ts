import {
  type AutomationRun,
  automationRequest,
  type ParsedParams,
  resolveDefaultMode,
  type SessionSummary,
} from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { defaultBackend } from '../sessions/registry.ts';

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
    ...supervised(ctx, job),
    connectorScope: scope,
    worktree: busy ? 'new' : 'main',
    title: job.name,
    prompt: text,
  });
}

/** Strangers write issue titles, and nobody reads them before the run starts: Yolo is not inherited there. */
function supervised(ctx: DaemonContext, { source, provider, backend }: AutomationRun['job']) {
  if (source.kind !== 'github' && source.kind !== 'sentry') return {};
  const id = backend ?? defaultBackend(provider);
  if (resolveDefaultMode(ctx.settings.get(), id) !== 'yolo') return {};
  const edits = ctx.sessions.backend(id)?.modes.find((m) => m.mode === 'accept-edits');
  return { mode: edits?.native === null ? ('ask' as const) : ('accept-edits' as const) };
}
