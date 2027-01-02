import type { AccountStatus, AccountSubscription } from '@aieditor/shared';
import { useEffect, useSyncExternalStore } from 'react';
import { useApiContext } from '../../api/context.ts';
import { type LiveSnapshot, useLiveStore } from '../../api/live.ts';
import { isMac } from '../../state/desktop.ts';
import { type AccountFlow, accountFlow } from './flow.ts';
import { type AccountRow, accountGone, accountRow, accountShown } from './logic.ts';
import { type SubscriptionFlow, subscriptionFlow } from './subscriptionFlow.ts';

const UNREAD: LiveSnapshot<undefined> = { data: undefined, loaded: false, loading: false, error: undefined };

export interface Account {
  flow: AccountFlow;
  /** Where somebody in the section goes, because it has nothing to show. */
  gone: ReturnType<typeof accountGone>;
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
  const { data } = useLiveStore(read && computer ? flow.status : null, UNREAD);
  const here = useSyncExternalStore(flow.subscribe, flow.here);
  const sold = !!useLiveStore(read && computer ? subscriptionFlow(api).status : null, UNREAD).data;
  const shown = accountShown(data);
  return {
    flow,
    gone: computer ? accountGone(here.visit, shown) : 'close',
    shown: data && shown ? { status: data, row: accountRow(data, here, { mac: isMac, sold }) } : undefined,
  };
}

/** Counts the sign-ins that began in this window and have arrived. Reads nothing. */
export function useArrivals(): number {
  const flow = accountFlow(useApiContext().api);
  return useSyncExternalStore(flow.subscribe, () => flow.here().arrived);
}

export interface SubscriptionHere {
  flow: SubscriptionFlow;
  /** Undefined: not read yet. Null: say nothing about subscriptions. */
  sub: AccountSubscription | null | undefined;
  status: AccountStatus | null | undefined;
  /** The page that the system did not open. */
  unopened: string | undefined;
}

/** The subscription of the account on this computer. */
export function useSubscription(): SubscriptionHere {
  const { api } = useApiContext();
  const flow = subscriptionFlow(api);
  const computer = api.role !== 'device';
  const sub = useLiveStore(computer ? flow.status : null, UNREAD).data;
  // While nothing is sold, nobody asks about the account for this.
  const status = useLiveStore(sub ? accountFlow(api).status : null, UNREAD).data;
  const unopened = useSyncExternalStore(flow.subscribe, flow.unopened);
  // This window was loaded again while somebody was in the browser.
  const away = !!sub?.subscribing;
  useEffect(() => {
    if (away) flow.expect();
  }, [away, flow]);
  return { flow, sub, status, unopened };
}
