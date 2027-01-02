import { KEEP_ACCOUNT_ARG } from '@aieditor/shared';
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
  router.register('account.status', () => account?.status() ?? null);
  router.register('account.refresh', () => account?.refresh() ?? null);
  router.register('account.signOut', ({ number }) => account?.signOut(number) ?? null);
  router.register('account.signIn', () =>
    account ? account.signIn() : fail('unsupported', 'Signing in needs the desktop app.'),
  );
  return async () => account?.stop();
}
