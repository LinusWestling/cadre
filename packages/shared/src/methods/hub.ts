/** Agent hub (D23–D25, D33, D35). */
import { z } from 'zod';
import type { SessionSummary } from '../domain/agents.ts';
import { MAX_SESSION_LIMIT, type SessionLimitOverride, type SpawnRequest } from '../domain/approvals.ts';
import type { Settings } from '../domain/system.ts';
import { hubLimit, type LimitRaiseDecision } from '../hubTools.ts';
import { def } from './def.ts';
import { backendId, effortId, empty, providerId, sessionId } from './schemas.ts';

export const hubMethods = {
  'hub.limitRaise.respond': def<LimitRaiseDecision>()(
    z
      .object({
        requestId: z.string().max(128),
        value: z.number().int().min(1).max(MAX_SESSION_LIMIT).nullable(),
      })
      .strict(),
    'device',
  ),
  'hub.limitOverride.list': def<SessionLimitOverride[]>()(z.object({ sessionId }).strict(), 'device'),
  'hub.limitOverride.reset': def<null>()(z.object({ sessionId, limit: hubLimit }).strict(), 'device'),
  'hub.spawn.list': def<SpawnRequest[]>()(empty, 'device'),
  'hub.spawn.respond': def<null>()(
    z
      .object({
        requestId: z.string().max(128),
        approve: z.boolean(),
        task: z.string().max(200_000).optional(),
        /** The card lets the user change agent, model and workspace before approving (ag-spawn). */
        provider: providerId.optional(),
        backend: backendId.optional(),
        model: z.string().max(100).optional(),
        /** Empty string: clear it (the CLI's default). */
        effort: z.union([effortId, z.literal('')]).optional(),
        worktree: z.enum(['new', 'parent']).optional(),
        /** Deny with note: passed to the parent agent. */
        note: z.string().max(2000).optional(),
        /** Queue until a child slot frees up instead of starting now (ag-auto limit card). */
        queue: z.boolean().optional(),
      })
      .strict(),
    'device',
  ),
  /**
   * The D39 opt-in "Let agents approve Kimi" on its own, so a paired phone can switch it (settings.set
   * stays desktop-only). Saved like any setting: it stays as set until switched again.
   */
  'hub.kimiAgentApproval.set': def<Settings>()(z.object({ enabled: z.boolean() }).strict(), 'device'),
  'hub.autoDelegate.set': def<SessionSummary>()(
    z.object({ sessionId, enabled: z.boolean() }).strict(),
    'device',
  ),
  /** The user says they logged in again: every session that waits for this provider's login goes on (D101). */
  'hub.loginDone': def<null>()(z.object({ provider: providerId }).strict(), 'device'),
  /** One-click handoff to another provider when a limit is hit (D35). Never automatic. */
  'hub.handoff': def<SessionSummary>()(
    z
      .object({
        sessionId,
        provider: providerId,
        backend: backendId.optional(),
        model: z.string().max(100).optional(),
        /** User-edited summary sent as the new session's first prompt (ag-handoff). */
        summary: z.string().max(20_000).optional(),
        /** Let the new session read the old chat via hub read_session (default true). */
        readChat: z.boolean().optional(),
        /** `same` (default): same checkout as the paused session. `new`: own worktree. */
        worktree: z.enum(['same', 'new']).optional(),
      })
      .strict(),
    'device',
  ),
} as const;
