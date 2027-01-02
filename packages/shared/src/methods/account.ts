/** The optional account. Only for the desktop window, and never with a session, a verifier or an account ID. */
import { z } from 'zod';
import type { AccountStatus } from '../domain/account.ts';
import { def } from './def.ts';
import { empty } from './schemas.ts';

export const accountMethods = {
  /** Asks nothing of the service. Null: this daemon runs without the desktop app, so it has nowhere to keep a session. */
  'account.status': def<AccountStatus | null>()(empty, 'desktop'),
  /** Settings → Account was opened, or "Try again" pressed there. The daemon decides whether the service is asked. */
  'account.refresh': def<AccountStatus | null>()(empty, 'desktop'),
  /** The app waits for the browser from here on, for an hour. Open `url` in the browser. A new one ends the one before.
      `number` is the one that `status` shows for it. Fails with `unsupported` where `status` is null or the computer can't
      keep a session safely, and with `conflict` for everything else: no account is offered, somebody is signed in, or
      signed out but still saved because the disk refuses. */
  'account.signIn': def<{ url: string; number: number }>()(empty, 'desktop'),
  /** Ends the sign-in with this number wherever it is: waiting, being saved, signed in, locked or still saved. Works
      without a network. Fails with `conflict` when it is over, and when the disk keeps it: `status` says which. */
  'account.signOut': def<AccountStatus | null>()(z.object({ number: z.int() }).strict(), 'desktop'),
} as const;
