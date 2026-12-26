import type { PermissionRequest, SessionSummary } from '@aieditor/shared';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { mergeOrder, orderByAttention, type SessionVisits } from '../../../domains/sessions/attention.ts';
import { useRepoTasks, useSpawnRequests } from '../../../domains/sessions/data.ts';
import { taskPins } from '../../../domains/sessions/task.ts';
import { useApp } from '../../../state/app.tsx';

export function useAttentionOrder(
  sessions: SessionSummary[],
  perms: PermissionRequest[],
  visits: SessionVisits,
) {
  const { repos } = useApp();
  const { active, archived: archivedTasks } = useRepoTasks();
  const pins = useMemo(() => taskPins(sessions, active), [sessions, active]);
  const spawns = useSpawnRequests();
  const { natural, ranks, spawnApprovals } = useMemo(() => {
    const spawnApprovals = spawns
      .filter((p) => p.state !== 'queued')
      .map((p) => ({ sessionId: p.parentSessionId, createdAt: p.createdAt }));
    const { groups, ranks } = orderByAttention(
      sessions,
      repos,
      [...perms, ...spawnApprovals],
      visits,
      new Set(pins.keys()),
    );
    return { spawnApprovals, natural: groups.map((group) => ({ ...group, foldRank: group.rank })), ranks };
  }, [sessions, repos, perms, spawns, visits, pins]);
  const [locked, setLocked] = useState(false);
  const committed = useRef(natural);
  // Held for as long as the pointer is over the list, also when it rests there: a row must not move under a click.
  const hold = () => setLocked(true);
  const unlock = () => setLocked(false);
  const groups = useMemo(() => {
    if (!locked) return natural;
    const previous = committed.current;
    const byRepo = new Map(previous.map((group) => [group.g.repoId, group]));
    return mergeOrder(
      previous.map(({ g }) => g.repoId),
      natural,
      ({ g }) => g.repoId,
    ).map((group) => ({
      ...group,
      foldRank: byRepo.get(group.g.repoId)?.foldRank ?? group.foldRank,
      tree: {
        ...group.tree,
        roots: mergeOrder(
          byRepo.get(group.g.repoId)?.tree.roots.map((s) => s.id) ?? [],
          group.tree.roots,
          (s) => s.id,
        ),
      },
    }));
  }, [locked, natural]);
  useLayoutEffect(() => {
    committed.current = groups;
  }, [groups]);
  // Shown again after another tab: the pointer may have left meanwhile.
  useLayoutEffect(() => setLocked(false), []);
  return {
    groups,
    pins,
    archivedTasks,
    spawnApprovals,
    ranks,
    pointer: { onPointerEnter: hold, onPointerMove: hold, onPointerLeave: unlock },
  };
}
