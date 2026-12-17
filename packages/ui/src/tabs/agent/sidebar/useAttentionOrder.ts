import type { PermissionRequest, SessionSummary } from '@aieditor/shared';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { mergeOrder, orderByAttention, type SessionVisits } from '../../../domains/sessions/attention.ts';
import { useSpawnRequests } from '../../../domains/sessions/data.ts';
import { useApp } from '../../../state/app.tsx';

export function useAttentionOrder(
  sessions: SessionSummary[],
  perms: PermissionRequest[],
  visits: SessionVisits,
) {
  const { repos } = useApp();
  const spawns = useSpawnRequests();
  const { natural, ranks } = useMemo(() => {
    const requests = spawns
      .filter((p) => p.state !== 'queued')
      .map((p) => ({ sessionId: p.parentSessionId, createdAt: p.createdAt }));
    const { groups, ranks } = orderByAttention(sessions, repos, [...perms, ...requests], visits);
    return { natural: groups.map((group) => ({ ...group, foldRank: group.rank })), ranks };
  }, [sessions, repos, perms, spawns, visits]);
  const [locked, setLocked] = useState(false);
  const committed = useRef(natural);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const unlock = () => {
    clearTimeout(timer.current);
    setLocked(false);
  };
  const hold = () => {
    clearTimeout(timer.current);
    setLocked(true);
    timer.current = setTimeout(unlock, 5000);
  };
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
  useLayoutEffect(() => {
    setLocked(false);
    return () => clearTimeout(timer.current);
  }, []);
  return { groups, ranks, pointer: { onPointerEnter: hold, onPointerMove: hold, onPointerLeave: unlock } };
}
