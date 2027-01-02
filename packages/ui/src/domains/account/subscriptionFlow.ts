import type { AccountSubscription, DesktopBridge } from '@aieditor/shared';
import { createLiveValue, type LiveApi, type LiveStore } from '../../api/live.ts';
import { desktop } from '../../state/desktop.ts';
import { type AccountFlow, accountFlow } from './flow.ts';
import { SUBSCRIPTION_PAGES } from './subscriptionLogic.ts';

/** `undefined`: not read yet. `null`: nothing is sold, or this daemon has no account. Then nobody hears of a subscription. */
export const accountSubscription = createLiveValue({
  method: 'account.subscription',
  params: {},
  reloadOn: 'account.changed',
});

type Returns = Pick<Window, 'addEventListener' | 'removeEventListener'>;

/**
 * What somebody presses about the subscription, once per connection. Everything about money happens in the browser. When
 * they come back to this window, the daemon asks what came of it. Nothing asks while they are away.
 */
export class SubscriptionFlow {
  readonly status: LiveStore<AccountSubscription | null | undefined>;
  readonly #api: LiveApi;
  readonly #account: AccountFlow;
  readonly #bridge: Pick<DesktopBridge, 'openInBrowser'> | undefined;
  readonly #window: Returns | undefined;
  #away = false;
  /** The page that the system did not open. */
  #unopened: string | undefined;
  readonly #readers = new Set<() => void>();

  constructor(
    api: LiveApi,
    account: AccountFlow = accountFlow(api),
    bridge: Pick<DesktopBridge, 'openInBrowser'> | undefined = desktop,
    view: Returns | undefined = typeof window === 'undefined' ? undefined : window,
  ) {
    this.#api = api;
    this.#account = account;
    this.#bridge = bridge;
    this.#window = view;
    this.status = accountSubscription(api);
  }

  subscribe = (reader: () => void): (() => void) => {
    this.#readers.add(reader);
    return () => void this.#readers.delete(reader);
  };
  unopened = (): string | undefined => this.#unopened;
  #set(unopened: string | undefined): void {
    this.#unopened = unopened;
    for (const reader of this.#readers) reader();
  }

  /** Opens the page for paying. Whoever is signed out signs in there, and here by the same. Pressed again, it opens again. */
  async begin(): Promise<void> {
    this.#set(undefined);
    const { data } = this.#account.status.getSnapshot();
    const now = this.status.getSnapshot().data;
    if (data?.state === 'waiting') {
      if (!(await this.#account.openPage(data.url))) this.#set(data.url);
      return this.expect();
    }
    if (now?.state === 'out') {
      await this.#account.signIn('subscribe');
      const { problem, unopened } = this.#account.here();
      if (problem)
        throw new Error(
          problem === 'storage'
            ? 'Turn on your computer’s password storage, then try again.'
            : 'Sign-in didn’t finish. Try again.',
        );
      this.#set(unopened);
      return this.expect();
    }
    const { url } = await this.#api.call('account.subscribe', {});
    if (!(await this.#open(url))) this.#set(url);
    this.expect();
  }

  /** What is paid in the browser meanwhile is paid all the same. */
  async cancel(): Promise<void> {
    this.#set(undefined);
    this.#over();
    const { data } = this.#account.status.getSnapshot();
    if (data?.state === 'waiting' || data?.state === 'finishing') await this.#account.cancel(data.number);
    await this.#api.call('account.subscribe.cancel', {});
  }

  check = (): Promise<unknown> => this.#api.call('account.subscription.check', {});

  async page(which: keyof typeof SUBSCRIPTION_PAGES): Promise<void> {
    if (!(await this.#open(SUBSCRIPTION_PAGES[which]))) throw new Error('The page didn’t open. Try again.');
    this.expect();
  }

  #open = async (url: string): Promise<boolean> =>
    (await this.#bridge?.openInBrowser(url).catch(() => false)) ?? false;

  /** Somebody is in the browser. The next time this window gets the focus, the daemon asks. */
  expect = (): void => {
    if (this.#away) return;
    this.#away = true;
    this.#window?.addEventListener('focus', this.#back);
  };
  #over(): void {
    this.#away = false;
    this.#window?.removeEventListener('focus', this.#back);
  }
  #back = (): void => {
    // Still signing in there. The daemon hears of that by itself.
    const { data } = this.#account.status.getSnapshot();
    if (data?.state === 'waiting' || data?.state === 'finishing') return;
    this.#over();
    void this.#api.call('account.subscription.check', {}).then(
      // Came back without having finished: the next time counts too.
      (now) => now?.subscribing && this.expect(),
      () => this.expect(),
    );
  };
}

const flows = new WeakMap<LiveApi, SubscriptionFlow>();
export function subscriptionFlow(api: LiveApi): SubscriptionFlow {
  const flow = flows.get(api) ?? new SubscriptionFlow(api);
  flows.set(api, flow);
  return flow;
}
