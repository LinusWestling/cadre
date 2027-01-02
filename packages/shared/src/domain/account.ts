/** The optional Cadre account on this computer, as the desktop window may see it. Nothing in Cadre needs one. */

/** The account's website: where the person signs in, and where the daemon asks about the session. */
export const ACCOUNT_ORIGIN = 'https://account.norrbits.com';
/** Where somebody deletes the account. The website asks them to sign in once more. */
export const ACCOUNT_DELETE_URL = `${ACCOUNT_ORIGIN}/delete`;

/** How the person signed in. */
export const ACCOUNT_WAYS = ['google', 'apple', 'github', 'password'] as const;
export type AccountWay = (typeof ACCOUNT_WAYS)[number];

export type AccountState =
  | {
      state: 'out';
      /**
       * `unfinished`: a sign-in ended without an account. `ended`: the service no longer knows this session.
       * `locked`: something is saved here that can't be read or opened right now. It stays until somebody signs in or out.
       */
      why?: 'unfinished' | 'ended' | 'locked';
    }
  /** The browser has the next step. `url` is the page to open, or to copy into another browser on this computer. */
  | { state: 'waiting'; url: string }
  /** The browser is done. Not signed in until the session is saved. */
  | { state: 'finishing' }
  | {
      state: 'in';
      /** Masked by the service. Text from outside: show it, never interpret it. */
      email: string;
      way: AccountWay;
      /** The last time the service confirmed it. */
      checkedAt: number;
      /** It was asked after that, and gave no usable answer or one that could not be saved. The person stays signed in. */
      stale: boolean;
    };

/** `available`: the service lists this app. Show nothing about accounts otherwise, unless somebody is signed in. */
export type AccountStatus = AccountState & { available: boolean };
