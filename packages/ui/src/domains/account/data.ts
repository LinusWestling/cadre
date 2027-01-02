import { useSyncExternalStore } from 'react';
import { useApiContext } from '../../api/context.ts';
import { type LiveSnapshot, useLiveStore } from '../../api/live.ts';
import { isMac } from '../../state/desktop.ts';
import { type AccountFlow, accountFlow } from './flow.ts';
import { type AccountRow, accountRow, accountShown } from './logic.ts';

const UNREAD: LiveSnapshot<undefined> = { data: undefined, loaded: false, loading: false, error: undefined };

export interface Account {
  flow: AccountFlow;
  /** The daemon looked since Settings was opened, so what is not `shown` is not there. */
  settled: boolean;
  /** What to show. Undefined: nothing about accounts. */
  shown:
    | { status: NonNullable<ReturnType<AccountFlow['status']['getSnapshot']>['data']>; row: AccountRow }
    | undefined;
}

/** `read`: false reads nothing, so an app in which nobody looks for an account never opens the protected storage. */
export function useAccount(read = true): Account {
  const { api } = useApiContext();
  const flow = accountFlow(api);
  // The account is the computer's. A paired device may not ask about it.
  const computer = api.role !== 'device';
  const { data, loaded } = useLiveStore(read && computer ? flow.status : null, UNREAD);
  const here = useSyncExternalStore(flow.subscribe, flow.here);
  const shown = data && accountShown(data);
  return {
    flow,
    settled: (loaded && here.looked) || !computer,
    shown: shown ? { status: data, row: accountRow(data, here, { mac: isMac }) } : undefined,
  };
}

/** Counts the sign-ins that began in this window and have arrived. Reads nothing. */
export function useArrivals(): number {
  const flow = accountFlow(useApiContext().api);
  return useSyncExternalStore(flow.subscribe, () => flow.here().arrived);
}
