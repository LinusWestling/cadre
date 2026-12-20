import type { EventMap, SessionSummary } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { RpcFailure } from '../../core/errors.ts';

export const AUTO_RESUME_DELAY_MS = 2 * 60 * 1000;
export const AUTO_RESUME_PROMPT =
  'Your usage limit has reset. Continue where you stopped; check your child sessions with list_sessions / wait first.';

function deadline(s: SessionSummary | undefined): number {
  return s && !s.parentId && !s.archived && s.state === 'paused' && s.usagePause
    ? Date.parse(s.autoResumeAt ?? '')
    : NaN;
}

/** Parent deadlines live in the session store alongside the usage pause. Re-arm them on startup. */
export function registerParentAutoResume(ctx: DaemonContext): void {
  let stopped = false;
  const timers = new Map<string, { at: number; timer: NodeJS.Timeout }>();

  function clear(id: string): void {
    clearTimeout(timers.get(id)?.timer);
    timers.delete(id);
  }

  function sync(s: SessionSummary, minDelay = 0): void {
    if (stopped) return;
    const at = ctx.settings.get().autoResumeParents ? deadline(s) : NaN;
    if (timers.get(s.id)?.at === at) return;
    clear(s.id);
    if (!Number.isFinite(at)) return;
    const timer = setTimeout(
      () => {
        timers.delete(s.id);
        const current = ctx.sessions.get(s.id);
        if (!current || deadline(current) !== at || !ctx.settings.get().autoResumeParents) return;
        if (Date.now() < at) {
          sync(current);
          return;
        }
        void ctx.sessions.resumeParentAfterLimit(s.id).catch((err) => {
          // A full provider can outlast the quota reset. Keep the original deadline until admitted.
          const paused = ctx.sessions.get(s.id);
          if (
            err instanceof RpcFailure &&
            (err.data as { code?: string } | undefined)?.code === 'provider-cap' &&
            paused &&
            deadline(paused) === at
          ) {
            sync(paused, 15_000);
            return;
          }
          ctx.log.warn('auto-resume: prompt failed', { sessionId: s.id, error: String(err) });
        });
      },
      Math.min(Math.max(minDelay, at - Date.now()), 2 ** 31 - 1),
    ).unref();
    timers.set(s.id, { at, timer });
  }

  const syncAll = () => ctx.sessions.list().forEach(sync);
  ctx.onStart.push(syncAll);
  const off = ctx.bus.onAny((topic, data) => {
    if (topic === 'session.updated') sync(data as SessionSummary);
    else if (topic === 'session.removed') clear((data as EventMap['session.removed']).sessionId);
    else if (topic === 'settings.changed') syncAll();
  });
  ctx.onStop.push(() => {
    stopped = true;
    off();
    for (const id of timers.keys()) clear(id);
  });
}
