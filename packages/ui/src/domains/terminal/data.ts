import type { SessionSummary, TerminalInfo } from '@aieditor/shared';
import { useMemo } from 'react';
import { liveFamily, useLiveList } from '../../api/live.ts';

// A launch can finish after a project switch or overtake the first list. Each project owns its
// snapshot and receives only its own PTYs. Session scrollback stays until the daemon releases it.
export const terminalLists = liveFamily<TerminalInfo[]>(
  (api, repoId) => ({
    initial: [],
    load: async () => (await api.call('terminal.list', { repoId })).filter((t) => t.repoId === repoId),
    on: {
      'terminal.opened': (list, t) =>
        t.repoId === repoId ? [...list.filter((old) => old.id !== t.id), t] : list,
      'terminal.exit': (list, { terminalId, exitCode }) => {
        const t = list.find((item) => item.id === terminalId);
        if (!t) return list;
        if (exitCode === null || (!t.command && !t.sessionId)) return list.filter((item) => item !== t);
        return list.map((item) =>
          item === t ? { ...t, alive: false, ...(t.command ? { command: { exitCode } } : {}) } : item,
        );
      },
    },
  }),
  true,
);

export function useDrawerShells(repoId: string | null) {
  const { list, ...state } = useLiveList(terminalLists, repoId);
  const shells = useMemo(() => list.filter((t) => !t.sessionId && (t.alive || t.command)), [list]);
  return { ...state, shells };
}

export function useSessionTerminal(session: SessionSummary | null) {
  const { list } = useLiveList(terminalLists, session?.repoId ?? null);
  return session ? (list.findLast((t) => t.sessionId === session.id) ?? null) : null;
}
