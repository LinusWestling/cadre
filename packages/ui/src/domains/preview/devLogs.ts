import type { DevServerState } from '@aieditor/shared';
import { useApiContext } from '../../api/context.ts';
import { liveFamily, useLiveStore } from '../../api/live.ts';

const LIMIT = 60_000;
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI colour codes from process logs
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export function visibleLog(text: string): string {
  const clean = text.replace(ANSI, '');
  return clean.trim() ? clean : '';
}

/** A detected port is only an alias. Only the workspace that launched the process has its output. */
export function devLogKey(state: DevServerState | undefined): string | null {
  const owner = state?.detected ? state.detected.managed : state;
  return owner ? JSON.stringify([owner.repoId, owner.configId]) : null;
}

export const devLogs = liveFamily<string>((api, key) => {
  const [repoId, configId] = JSON.parse(key) as [string, string];
  return {
    initial: '',
    load: async () => (await api.call('devserver.logs', { repoId, configId, tail: 500 })).slice(-LIMIT),
    on: {
      'devserver.log': (text, event) =>
        event.repoId === repoId && event.configId === configId
          ? ((event.reset ? '' : text) + event.chunk).slice(-LIMIT)
          : text,
    },
    // The daemon appends before emitting and reads this tail synchronously. On the same desktop
    // socket every chunk preceding the reply is already in its tail. Replaying would duplicate it.
    replay: { 'devserver.log': (text) => text },
  };
}, true);

const empty = { data: '', loaded: false, loading: false, error: undefined };

export function useDevLogs(key: string) {
  const { api } = useApiContext();
  const store = devLogs(api, key);
  const snapshot = useLiveStore(store, empty);
  return { logs: visibleLog(snapshot.data), clear: () => store.set('') };
}
