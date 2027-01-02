/** The optional account. Only for the desktop window, and never with a session, a verifier or an account ID. */
import { z } from 'zod';
import type { AccountStatus, AccountSubscription } from '../domain/account.ts';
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
      signed out but still saved because the disk refuses. `to`: what it is for. With `subscribe` the page goes on to the
      plans, and with both of them this computer uses the subscription as soon as there is one. */
  'account.signIn': def<{ url: string; number: number }>()(
    z.object({ to: z.enum(['subscribe', 'connect']).optional() }).strict(),
    'desktop',
  ),
  /** Ends the sign-in with this number wherever it is: waiting, being saved, signed in, locked or still saved. Works
      without a network. Fails with `conflict` when it is over, and when the disk keeps it: `status` says which. */
  'account.signOut': def<AccountStatus | null>()(z.object({ number: z.int() }).strict(), 'desktop'),
  /** What is known now. Asks nothing. Null: nothing is sold, so there is nothing to say about a subscription. */
  'account.subscription': def<AccountSubscription | null>()(empty, 'desktop'),
  /** Asks the service now: somebody came back from the browser, or pressed Retry. */
  'account.subscription.check': def<AccountSubscription | null>()(empty, 'desktop'),
  /** For somebody who is signed in. Open `url` in the browser. Everything about money happens there. */
  'account.subscribe': def<{ url: string }>()(empty, 'desktop'),
  /** Cancel in the app. What the browser has open stays open. */
  'account.subscribe.cancel': def<null>()(empty, 'desktop'),
  /** Make this computer, or a phone that is paired with it, one of the devices of the subscription. `replace`: the one that
      goes for it. Without a free place nothing changes, and the answer says so: `place`, or the phone in `waiting`. */
  'account.devices.add': def<AccountSubscription | null>()(
    z.object({ deviceId: z.string().max(64).optional(), replace: z.string().max(64).optional() }).strict(),
    'desktop',
  ),
  /** Somebody else can have its place at once. It may go on working for up to three days. */
  'account.devices.remove': def<AccountSubscription | null>()(
    z.object({ id: z.string().max(64) }).strict(),
    'desktop',
  ),
} as const;
