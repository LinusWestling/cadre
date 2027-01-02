import { ACCOUNT_ORIGIN, type AccountStatus, type AccountWay, APP_NAME } from '@aieditor/shared';

/** The visit to the account section of Settings that is going on. Nothing of an earlier one counts. */
export interface AccountVisit {
  /** The daemon has looked and said what is true now, or it took too long or failed. What is known by now decides. */
  settled: boolean;
  /** There was something to see in the section. */
  seen: boolean;
}

/** What the window knows besides the daemon's status: what somebody pressed here, and what came of it. */
export interface AccountHere {
  /** Waiting for the daemon or the system. */
  busy?: 'signIn' | 'cancel' | 'check' | 'signOut' | undefined;
  /** What the last sign-in from here failed with. `storage`: this computer can't keep one safely. */
  problem?: 'signIn' | 'storage' | undefined;
  /** The link that the system did not open. */
  unopened?: string | undefined;
  /** How many sign-ins that began in this window have arrived. */
  arrived: number;
  visit?: AccountVisit | undefined;
}

/** `askSignOut`: after a question. */
export type AccountAction = 'signIn' | 'cancel' | 'copy' | 'check' | 'signOut' | 'askSignOut';
export interface AccountButton {
  does: AccountAction;
  label: string;
  ghost?: boolean;
  /** Its own work is under way. */
  busy?: boolean;
}
export interface AccountRow {
  title: string;
  hint?: string;
  warn?: boolean;
  /** The title is the masked address: text from outside. */
  address?: boolean;
  buttons: AccountButton[];
}

const WAYS: Record<AccountWay, string> = {
  google: 'Google',
  apple: 'Apple',
  github: 'GitHub',
  password: 'Email and password',
};

/**
 * Whether the app says anything about accounts. Without the service's word for it (`available`), only while something of
 * a sign-in is on this computer: somebody must still see it, and be able to remove it.
 */
export const accountShown = (status: AccountStatus | null | undefined): boolean =>
  !!status && (status.available || status.state !== 'out' || status.why === 'locked');

/**
 * Where a visit goes when the section has nothing to show. `agents`: somebody saw it, and stays in Settings. `close`: its
 * link is an unknown one. Undefined: stay, or wait for what the daemon says.
 */
export const accountGone = (
  visit: AccountVisit | undefined,
  shown: boolean,
): 'agents' | 'close' | undefined => {
  if (!visit || shown) return undefined;
  return visit.seen ? 'agents' : visit.settled ? 'close' : undefined;
};

/** "at 10:42", or the day when it was not today. */
function when(time: number, now: number): string {
  const then = new Date(time);
  if (then.toDateString() === new Date(now).toDateString())
    return `at ${then.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  return `on ${then.toLocaleDateString([], { day: 'numeric', month: 'long' })}`;
}

function signedOut(
  status: AccountStatus & { state: 'out' },
  here: AccountHere,
  { mac, sold }: { mac: boolean; sold?: boolean },
): AccountRow {
  const busy = here.busy === 'signIn';
  const again = (label: string): AccountButton[] => [
    { does: 'signIn', label: busy ? 'Opening…' : label, busy },
  ];
  if (status.why === 'locked')
    return {
      title: 'Your sign-in is locked',
      hint: `Unlock your ${mac ? 'Keychain' : 'computer’s password storage'}, then try again.`,
      warn: true,
      buttons: [
        { does: 'askSignOut', label: 'Sign out', ghost: true },
        {
          does: 'check',
          label: here.busy === 'check' ? 'Checking…' : 'Try again',
          busy: here.busy === 'check',
        },
      ],
    };
  if (here.problem === 'storage')
    return {
      title: `${APP_NAME} can’t sign you in here`,
      hint: 'Turn on your computer’s password storage, then try again.',
      warn: true,
      buttons: again('Try again'),
    };
  if (here.problem === 'signIn' || status.why === 'unfinished')
    return { title: 'Sign-in didn’t finish', warn: true, buttons: again('Try again') };
  if (status.why === 'ended') return { title: 'You were signed out', buttons: again('Sign in') };
  return {
    title: 'Not signed in',
    hint: sold
      ? `Optional. Only a ${APP_NAME} Connect subscription needs an account.`
      : `Optional. ${APP_NAME} and Connect work without an account.`,
    buttons: again('Sign in'),
  };
}

/** The one row of Settings → Account. */
export function accountRow(
  status: AccountStatus,
  here: AccountHere,
  /** `sold`: there are subscriptions. */
  { mac, sold = false, now = Date.now() }: { mac: boolean; sold?: boolean; now?: number },
): AccountRow {
  if (status.state === 'leaving' && !status.stuck) return { title: 'Signing you out', buttons: [] };
  if (status.state === 'leaving')
    return {
      title: 'Sign-out didn’t finish',
      hint: 'Your sign-in is still saved on this computer.',
      warn: true,
      buttons: [
        {
          does: 'signOut',
          label: here.busy === 'signOut' ? 'Signing out…' : 'Try again',
          busy: here.busy === 'signOut',
        },
      ],
    };
  const cancel: AccountButton = {
    does: 'cancel',
    label: 'Cancel',
    ghost: true,
    busy: here.busy === 'cancel',
  };
  if (status.state === 'finishing') return { title: 'Signing you in', buttons: [cancel] };
  if (status.state === 'waiting') {
    const buttons: AccountButton[] = [cancel, { does: 'copy', label: 'Copy link' }];
    if (here.unopened === status.url)
      return {
        title: 'Your browser didn’t open',
        hint: 'Copy the link and open it in any browser on this computer.',
        warn: true,
        buttons,
      };
    return {
      title: 'Finish in your browser',
      hint: `Sign in at ${new URL(ACCOUNT_ORIGIN).host}. You will be signed in here too.`,
      buttons,
    };
  }
  if (status.state === 'out') return signedOut(status, here, { mac, sold });
  const way = WAYS[status.way];
  return {
    title: status.email,
    address: true,
    hint: status.stale && status.checkedAt > 0 ? `${way}. Last checked ${when(status.checkedAt, now)}.` : way,
    buttons: [{ does: 'askSignOut', label: 'Sign out', ghost: true }],
  };
}

/** The row in the profile menu. `starts`: pressing it begins a sign-in. Otherwise it only opens the section. */
export function accountMenu(
  row: AccountRow,
  status: AccountStatus,
): { label: string; address: boolean; starts: boolean } {
  const starts = status.state === 'out' && row.buttons.some(({ does }) => does === 'signIn');
  return { label: starts ? 'Sign in' : row.title, address: !!row.address, starts };
}

/** What a screen reader hears once when the row changes. The address stays on the screen. */
export const accountNews = (row: AccountRow): string =>
  row.address ? 'You’re signed in.' : `${row.title}.${row.hint ? ` ${row.hint}` : ''}`;
