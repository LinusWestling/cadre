import type { DevServerLog, DevServerState } from '@aieditor/shared';
import { useState } from 'react';
import { useApiContext } from '../../api/context.ts';
import { liveFamily, useLiveStore } from '../../api/live.ts';

const LIMIT = 60_000;
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI colour codes from process logs
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

type ClearPoint = Pick<DevServerLog, 'runId' | 'end'>;

export function visibleLog(log: DevServerLog, cleared?: ClearPoint): string {
  const hidden = cleared?.runId === log.runId ? Math.max(0, cleared.end - (log.end - log.chunk.length)) : 0;
  const clean = log.chunk.slice(hidden).replace(ANSI, '');
  return clean.trim() ? clean : '';
}

/** A detected port is only an alias. Only the workspace that launched the process has its output. */
export function devLogKey(state: DevServerState | undefined): string | null {
  const owner = state?.detected ? state.detected.managed : state;
  return owner ? JSON.stringify([owner.repoId, owner.configId]) : null;
}

const initial = { runId: '', end: 0, chunk: '' };

export const devLogs = liveFamily<DevServerLog>((api, key) => {
  const [repoId, configId] = JSON.parse(key) as [string, string];
  return {
    initial,
    load: () => api.call('devserver.logTail', { repoId, configId }),
    on: {
      'devserver.log': (log, event) => {
        if (event.repoId !== repoId || event.configId !== configId) return log;
        const { runId, end, chunk } = event;
        const previous = log.runId === runId ? log.chunk : '';
        return { runId, end, chunk: (previous + chunk).slice(-LIMIT) };
      },
    },
    // The daemon appends before emitting and reads this tail synchronously. On the same desktop
    // socket every chunk preceding the reply is already in its tail. Replaying would duplicate it.
    replay: { 'devserver.log': (text) => text },
  };
}, true);

const empty = { data: initial, loaded: false, loading: false, error: undefined };

export function useDevLogs(key: string) {
  const { api } = useApiContext();
  const store = devLogs(api, key);
  const { data } = useLiveStore(store, empty);
  // Keep the user's boundary through a reconnect. A new process has a different runId.
  const [cleared, setCleared] = useState<ClearPoint>();
  return {
    logs: visibleLog(data, cleared),
    clear: () => setCleared({ runId: data.runId, end: data.end }),
  };
}
