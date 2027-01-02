import { type AccountStatus, KEEP_ACCOUNT_ARG } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { Router } from '../../core/router.ts';
import { type SealerPort, sealer } from '../remote/index.ts';
import { type AccountDeps, AccountService } from './service.ts';

export type { AccountDeps } from './service.ts';

/**
 * What the daemon gets from the desktop app. Only an installed app says that it keeps the account. Every other build
 * shares the installed app's data folder, so its session stays in memory.
 */
export const accountDeps = (port: SealerPort, argv: string[]): AccountDeps => ({
  vault: argv.includes(KEEP_ACCOUNT_ARG) ? sealer(port, 'account') : 'memory',
});

/**
 * The optional account. Does nothing, on disk or on the network, until the window calls one of these. Returns its stop,
 * which the daemon calls before it waits for the agents.
 */
export function registerAccount(router: Router, ctx: DaemonContext, deps?: AccountDeps): () => Promise<void> {
  const account = deps && new AccountService(deps, ctx);
  const register = (
    method: 'account.status' | 'account.refresh' | 'account.cancel' | 'account.signOut',
    run: (account: AccountService) => Promise<AccountStatus>,
  ) => router.register(method, () => (account ? run(account) : null));
  register('account.status', (a) => a.status());
  register('account.refresh', (a) => a.refresh());
  register('account.cancel', (a) => a.cancel());
  register('account.signOut', (a) => a.signOut());
  router.register('account.signIn', () =>
    account ? account.signIn() : fail('unsupported', 'Signing in needs the desktop app.'),
  );
  return async () => account?.stop();
}
