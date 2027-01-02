/** The optional Cadre account on this computer, as the desktop window may see it. Nothing in Cadre needs one. */

/** The account's website: where the person signs in, and where the daemon asks about the session. */
export const ACCOUNT_ORIGIN = 'https://account.norrbits.com';
/** Where somebody deletes the account. The website asks them to sign in once more. */
export const ACCOUNT_DELETE_URL = `${ACCOUNT_ORIGIN}/delete`;
/** Where somebody manages a subscription from the website: cancels it, or changes the card. */
export const ACCOUNT_PAGE_URL = `${ACCOUNT_ORIGIN}/account`;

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

/* ---------------- the subscription ---------------- */

/** Where a subscription was bought, and so where it is cancelled. */
export const SUBSCRIPTION_STORES = ['web', 'apple', 'google'] as const;
export type SubscriptionStore = (typeof SUBSCRIPTION_STORES)[number];
/**
 * `grace`: a payment failed and is tried again, and everything still works. `cancelled`: works until its end. `pending`: paid
 * and not confirmed. `failed`: the payment never came through.
 */
export const SUBSCRIPTION_STATES = ['trial', 'active', 'grace', 'cancelled', 'pending', 'failed'] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];
export const DEVICE_SYSTEMS = ['macos', 'windows', 'linux', 'ios', 'android'] as const;
export type DeviceSystem = (typeof DEVICE_SYSTEMS)[number];
/** Computers and phones together. */
export const SUBSCRIPTION_DEVICES = 3;

export interface Subscription {
  id: string;
  store: SubscriptionStore;
  plan: 'monthly' | 'yearly';
  state: SubscriptionState;
  /** Milliseconds since the epoch: the next payment, or the end. Null: nobody has said. */
  until: number | null;
  renews: boolean;
}

/** One of the devices that the subscription covers. */
export interface SubscriptionDevice {
  /** Says nothing by itself. Names the device in a request. */
  id: string;
  /** Null: a kind that this version doesn't know. */
  system: DeviceSystem | null;
  /** The day it was added, in milliseconds since the epoch. */
  added: number;
  /** A phone that is paired with this computer, by the name it has here. The service knows no names. */
  name?: string;
  /** This computer. */
  here?: true;
}

/** A phone that is paired over Connect and is none of the devices. */
export interface WaitingPhone {
  deviceId: string;
  name: string;
  /** Its version of the app knows nothing of subscriptions. */
  old: boolean;
}

/** The subscription of the account on this computer. */
export interface AccountSubscription {
  /**
   * `out`: nobody is signed in. `unread`: signed in, and nobody has asked or answered yet. `unknown`: the service can't say
   * right now. None of these means that nothing is paid. Only `none` does.
   */
  state: SubscriptionState | 'none' | 'unknown' | 'out' | 'unread';
  /** What gives access first. More than one that `renews` is paid twice. */
  subscriptions: Subscription[];
  /** A page for paying is open in some browser, or was paid on and is not confirmed. */
  paying: 'open' | 'processing' | null;
  devices: SubscriptionDevice[];
  /** Whether this computer is one of them. Null: nobody has said. */
  place: boolean | null;
  waiting: WaitingPhone[];
  /** Connect works until then, whatever becomes of the service. Milliseconds since the epoch. */
  until: number | null;
  /** The last question got no usable answer. What is here is what was known before. */
  silent: boolean;
  /** Somebody pressed Subscribe here, and the browser has the next step. */
  subscribing: boolean;
}
