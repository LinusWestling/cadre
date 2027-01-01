import { type ApiClient, ApiError } from '../../api/client.ts';
import type { ConnectWait } from './connectLogic.ts';

type SetupCommand = Pick<ConnectWait, 'backend' | 'kind' | 'repoId'>;

export function setupCommandKey({ backend, kind }: SetupCommand) {
  return `setup:${backend}:${kind}`;
}

/** Keep ownership until the daemon confirms that the setup command is closed or absent. */
export function closeSetupTerminal(
  api: Pick<ApiClient, 'call' | 'onState' | 'state'>,
  command: SetupCommand,
  launch: Promise<{ id: string }>,
  closed: () => void,
  failed: (error: Error) => void,
) {
  let closing = false;
  let finished = false;
  let reconnected = false;
  const attempt = async () => {
    if (closing || finished || api.state !== 'open') return;
    closing = true;
    try {
      const terminal = await launch.catch(() => undefined);
      if (api.state !== 'open') return;
      const id =
        terminal?.id ??
        (await api.call('terminal.list', { repoId: command.repoId, key: setupCommandKey(command) }))[0]?.id;
      if (id) {
        try {
          await api.call('terminal.close', { terminalId: id });
        } catch (error) {
          if (!(error instanceof ApiError && error.code === 'not_found')) throw error;
        }
      }
      finished = true;
      unsubscribe();
      closed();
    } catch (error) {
      if (api.state === 'open') failed(error as Error);
    } finally {
      closing = false;
      if (reconnected) {
        reconnected = false;
        void attempt();
      }
    }
  };
  const unsubscribe = api.onState(() => {
    if (api.state !== 'open') return;
    if (closing) reconnected = true;
    else void attempt();
  });
  return attempt;
}
