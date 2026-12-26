import type { ChatItem, SessionSummary } from '@aieditor/shared';
import type { SubagentHistory } from '../agents/index.ts';
import type { Entry } from './store.ts';

export interface BackfillDeps {
  /** Claude's own sub-agent files (agents' reader, wired in daemon.ts). */
  history: SubagentHistory;
  get(id: string): Entry | undefined;
  update(e: Entry, patch: Partial<SessionSummary>): void;
  append(e: Entry, item: ChatItem): void;
}

/**
 * Finished Claude sub-agents whose chat has no task prompt yet (saved by an older build, or the app
 * was closed mid-run) get their transcript from Claude's own sub-agent file. Items already there
 * (tool cards from hooks, the final report) are kept; the rest are merged by id, the timeline sorts by time.
 * One without an effort level takes the model and effort it ran at from the same file.
 */
export async function backfillSubagents(entries: Entry[], deps: BackfillDeps): Promise<void> {
  for (const e of entries) {
    const s = e.summary;
    if (s.origin !== 'subagent' || s.backend !== 'claude-native' || !s.externalId || !s.parentId) continue;
    if (['starting', 'running', 'waiting'].includes(s.state)) continue;
    const bare = !e.userTitle && !s.agentType;
    // Saved by a build that did not note the effort (nor, for some, the model that really ran).
    const unnoted = !s.effort;
    if (!bare && !unnoted && e.items.some((i) => i.kind === 'user')) continue;
    const parentSid = deps.get(s.parentId)?.summary.externalId;
    if (!parentSid) continue;
    const file = await deps.history.locate({
      parentSessionId: parentSid,
      agentId: s.externalId,
      agentType: s.agentType ?? s.title,
      createdAt: s.createdAt,
    });
    // Saved with the bare agent type as title: take the task description from Claude's meta.json.
    if (file && bare && !e.userTitle) {
      const meta = await deps.history.meta(file, s.externalId);
      if (meta?.title && (meta.agentType === s.title || s.title === 'Sub-agent'))
        deps.update(e, { title: meta.title, ...(meta.agentType ? { agentType: meta.agentType } : {}) });
    }
    if (file && unnoted) {
      const run = await deps.history.run(file);
      if (run?.effort) deps.update(e, run);
    }
    if (e.items.some((i) => i.kind === 'user')) continue;
    const items = file ? await deps.history.items(file, s.id, s.worktreePath) : null;
    if (!items) continue;
    const reports = new Set(
      e.items.flatMap((i) => (i.kind === 'agent' && !i.shortened ? [i.text.trim()] : [])),
    );
    for (const it of items) {
      if (e.index.has(it.id)) continue;
      if (it.kind === 'agent' && !it.shortened && reports.has(it.text.trim())) continue;
      deps.append(e, it);
    }
  }
}
