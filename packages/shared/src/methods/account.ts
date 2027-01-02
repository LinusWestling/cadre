/** The optional account. Only for the desktop window, and never with a session, a verifier or an account ID. */
import type { AccountStatus } from '../domain/account.ts';
import { def } from './def.ts';
import { empty } from './schemas.ts';

export const accountMethods = {
  /** Asks nothing of the service. Null: this daemon runs without the desktop app, so it has nowhere to keep a session. */
  'account.status': def<AccountStatus | null>()(empty, 'desktop'),
  /** Settings → Account was opened, or "Try again" pressed there. The daemon decides whether the service is asked. */
  'account.refresh': def<AccountStatus | null>()(empty, 'desktop'),
  /** The app waits for the browser from here on, for an hour. Open `url` in the browser. A new one ends the one before.
      Fails with `unsupported` where `status` is null. */
  'account.signIn': def<{ url: string }>()(empty, 'desktop'),
  'account.cancel': def<AccountStatus | null>()(empty, 'desktop'),
  /** Ends the session at the service and removes it from this computer. Works without a network. Fails when the disk keeps it: signed out then
      holds until the app closes, and the person should try again. */
  'account.signOut': def<AccountStatus | null>()(empty, 'desktop'),
} as const;
