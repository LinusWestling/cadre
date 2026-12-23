import { APP_SLUG } from '../app.ts';
import { inactiveSince, type SessionSummary } from './agents.ts';
import { type NotificationPreferences, PHONE_STATUS } from './notificationPreferences.ts';

export const SUMMARY_KEY = `${APP_SLUG}-inbox`;
export const SUMMARY_LINGER_MS = 120_000;

/** Only counts cross the relay. The same calculation runs on the connected phone and its computer. */
export function liveSummary(
  sessions: readonly SessionSummary[],
  requests: ReadonlySet<string>,
  prefs: NotificationPreferences,
  now: number,
) {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const trees = new Map<
    string,
    { repo: string; needs: boolean; busy: boolean; open: boolean; ended: number; started: number }
  >();
  for (const s of sessions) {
    if (s.archived) continue;
    let root = s;
    for (let depth = 0; root.parentId && depth < 32; depth++) {
      const parent = byId.get(root.parentId);
      if (!parent) break;
      root = parent;
    }
    if (root.archived) continue;
    const tree = trees.get(root.id) ?? {
      repo: root.repoId,
      needs: false,
      busy: false,
      open: false,
      ended: 0,
      started: Date.parse(root.createdAt) || 0,
    };
    const ended = inactiveSince(s) || 0;
    const recent = ended > now - SUMMARY_LINGER_MS;
    tree.needs ||=
      (prefs.standard.approval &&
        (requests.has(s.id) ||
          s.state === 'waiting' ||
          s.state === 'login-needed' ||
          (s.state === 'error' && recent))) ||
      (prefs.standard.usageLimit && s.state === 'paused' && !!s.usagePause);
    tree.busy ||= s.state === 'running' || s.state === 'starting' || !!s.background;
    // Not finished, even when its alerts are switched off.
    tree.open ||= s.state === 'waiting' || s.state === 'login-needed' || s.state === 'paused';
    if (recent && prefs.standard.finished && (s.state === 'idle' || s.state === 'done'))
      tree.ended = Math.max(tree.ended, ended);
    trees.set(root.id, tree);
  }
  let working = 0,
    waiting = 0,
    done = 0,
    endedAt = 0,
    startedAt = Infinity;
  const projects = new Set<string>();
  for (const [id, tree] of trees) {
    if (tree.needs) waiting++;
    else if (
      !prefs.standard.finished &&
      !prefs.visual.liveProgress &&
      !prefs.visual.runningOnLockScreen &&
      !prefs.visual.followedSessions.includes(id)
    )
      continue;
    else if (tree.busy) working++;
    else if (tree.ended && !tree.open) {
      done++;
      endedAt = Math.max(tree.ended, endedAt);
    } else continue;
    projects.add(tree.repo);
    startedAt = Math.min(startedAt, tree.started);
  }
  if (!working && !waiting && !done) return null;
  const summary = { working, waiting, done, projects: projects.size };
  const common = { summary, startedAt, route: '' as const, host: '' as const, buttons: false };
  if (waiting) return { ...common, kind: 'waiting' as const, step: PHONE_STATUS.permission };
  if (working) return { ...common, kind: 'working' as const, step: PHONE_STATUS.working };
  return { ...common, kind: 'finished' as const, step: PHONE_STATUS.completed, endedAt };
}
