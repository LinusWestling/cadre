import { KEEP_ACCOUNT_ARG } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { Router } from '../../core/router.ts';
import { type ConnectRoom, type SealerPort, sealer } from '../remote/index.ts';
import { AccountApi } from './api.ts';
import { Installation } from './device.ts';
import { type AccountDeps, AccountService } from './service.ts';
import { SubscriptionService } from './subscription.ts';

export type { AccountDeps } from './service.ts';

const HOUR = 60 * 60_000;

/**
 * What the daemon gets from the desktop app. Only an installed app says that it keeps the account. Every other build
 * shares the installed app's data folder, so its session stays in memory.
 */
export const accountDeps = (port: SealerPort, argv: string[]): AccountDeps => ({
  vault: argv.includes(KEEP_ACCOUNT_ARG) ? sealer(port, 'account') : 'memory',
});

/**
 * The optional account. Does nothing, on disk or on the network, until the window calls one of these, unless this computer
 * uses the account's subscription or Connect asks for one. Returns its stop, which the daemon calls before it waits for the
 * agents. `room`: Connect on this computer.
 */
export function registerAccount(
  router: Router,
  ctx: DaemonContext,
  deps?: AccountDeps,
  room?: ConnectRoom | null,
): () => Promise<void> {
  const account = deps && new AccountService(deps, ctx);
  const now = deps?.now ?? Date.now;
  const dataDir = deps && deps.vault !== 'memory' ? ctx.config.dataDir : null;
  const subscription =
    account && room
      ? new SubscriptionService({
          api: new AccountApi(deps.fetch, deps.origin),
          account,
          room,
          installation: new Installation(dataDir),
          dataDir,
          now,
          random: deps.random,
          changed: () => ctx.bus.emit('account.changed', null),
        })
      : undefined;
  let stopped = false;
  let opened: number | undefined;

  /**
   * As if somebody looked, because nobody does. At most once an hour: the system can ask the person for a password, and
   * Connect says more often than that what it needs.
   */
  const open = async () => {
    if (stopped || !account || !subscription) return;
    if (account.kept && account.selling) return subscription.places.poke();
    const since = opened === undefined ? HOUR : now() - opened;
    if (since >= 0 && since < HOUR) return;
    opened = now();
    await account.refresh();
    await subscription.look(false);
    subscription.places.poke();
  };
  if (subscription && room) {
    const unsubscribe = ctx.bus.onAny((topic) => {
      if (topic === 'connect.changed' && room.needed()) void open();
      else if (topic === 'connect.changed' || topic === 'devices.changed' || topic === 'account.changed')
        subscription.places.poke();
    });
    ctx.onStart.push(async () => {
      // Not waited for: the system can ask the person for a password.
      void subscription.places.used().then((used) => (used ? open() : undefined));
    });
    ctx.onStop.push(async () => unsubscribe());
  }

  const missing = () => fail('unsupported', 'Signing in needs the desktop app.');
  router.register('account.status', () => account?.status() ?? null);
  router.register('account.refresh', async () => {
    const status = (await account?.refresh()) ?? null;
    // Nobody waits for this. The window hears of it.
    void subscription?.look(false);
    return status;
  });
  router.register('account.signOut', ({ number }) => account?.signOut(number) ?? null);
  router.register('account.signIn', ({ to }) => (account ? account.signIn(to) : missing()));
  router.register('account.subscription', () => subscription?.status() ?? null);
  router.register('account.subscription.check', () => subscription?.check() ?? null);
  router.register('account.subscribe', () => (subscription ? subscription.subscribe() : missing()));
  router.register('account.subscribe.cancel', async () => {
    await subscription?.cancel();
    return null;
  });
  router.register('account.devices.add', ({ deviceId, replace }) =>
    subscription ? subscription.add(deviceId, replace) : missing(),
  );
  router.register('account.devices.remove', ({ id }) => (subscription ? subscription.remove(id) : missing()));
  return async () => {
    stopped = true;
    await Promise.all([account?.stop(), subscription?.stop()]);
  };
}
