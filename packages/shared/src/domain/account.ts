/** The optional Cadre account on this computer, as the desktop window may see it. Nothing in Cadre needs one. */

/** The account's website: where the person signs in, and where the daemon asks about the session. */
export const ACCOUNT_ORIGIN = 'https://account.norrbits.com';
/** Where somebody deletes the account. The website asks them to sign in once more. */
export const ACCOUNT_DELETE_URL = `${ACCOUNT_ORIGIN}/delete`;

/** How the person signed in. */
export const ACCOUNT_WAYS = ['google', 'apple', 'github', 'password'] as const;
export type AccountWay = (typeof ACCOUNT_WAYS)[number];

/**
 * `number`: which sign-in this is about, from the press of Sign in until nothing of it is left here. It lives only in
 * this run of the daemon and says nothing about the account. What somebody presses names it, so it never hits another one.
 */
export type AccountState =
  | {
      state: 'out';
      /** `unfinished`: a sign-in ended without an account. `ended`: the service no longer knows this session. */
      why?: 'unfinished' | 'ended';
    }
  /** Something is saved here that can't be read or opened right now. It stays until somebody signs in or out. */
  | { state: 'out'; why: 'locked'; number: number }
  /** Signed out, and the sign-in is being removed from this computer. `stuck`: the disk refused, so it is still saved. */
  | { state: 'leaving'; number: number; stuck: boolean }
  /** The browser has the next step. `url` is the page to open, or to copy into another browser on this computer. */
  | { state: 'waiting'; number: number; url: string }
  /** The browser is done. Not signed in until the session is saved. */
  | { state: 'finishing'; number: number }
  | {
      state: 'in';
      number: number;
      /** Masked by the service. Text from outside: show it, never interpret it. */
      email: string;
      way: AccountWay;
      /** The last time the service confirmed it. */
      checkedAt: number;
      /** It was asked after that, and gave no usable answer or one that could not be saved. The person stays signed in. */
      stale: boolean;
    };

/** `available`: the service lists this app. Otherwise show nothing about accounts, unless something of one is here. */
export type AccountStatus = AccountState & { available: boolean };
