import {
  ACCOUNT_PAGE_URL,
  type AccountStatus,
  type AccountSubscription,
  APP_NAME,
  type ConnectStatus,
  type DeviceSystem,
  SUBSCRIPTION_DEVICES,
  type Subscription,
  type SubscriptionDevice,
  type SubscriptionStore,
  type WaitingPhone,
} from '@aieditor/shared';

/** What a button about the subscription does. `manage` and the two stores open a page in the browser. */
export type SubscriptionAction =
  | 'subscribe'
  | 'cancel'
  | 'again'
  | 'copy'
  | 'check'
  | 'switch'
  | 'free'
  | 'use'
  | 'manage'
  | 'apple'
  | 'google';
export interface SubscriptionButton {
  does: SubscriptionAction;
  label: string;
  tone?: 'pri' | 'ghost';
}
export interface SubscriptionRow {
  id: string;
  title: string;
  hint?: string | undefined;
  warn?: boolean;
  buttons: SubscriptionButton[];
  /** `use`: the phone that it is about. Without one it is this computer. */
  phone?: WaitingPhone;
}

export const PRICE = '$39.99 a year or $4.99 a month';
export const SUBSCRIPTION_PAGES = {
  manage: ACCOUNT_PAGE_URL,
  apple: 'https://apps.apple.com/account/subscriptions',
  google: 'https://play.google.com/store/account/subscriptions',
} as const;
const STORES: Record<SubscriptionStore, string> = {
  web: 'Website',
  apple: 'App Store',
  google: 'Google Play',
};
const PLANS = { monthly: 'Monthly', yearly: 'Yearly' } as const;

/** "16 January", and the year if it is another one. */
export function day(time: number, now: number, timeZone?: string): string {
  const year = (of: number) => new Date(of).toLocaleDateString('en-GB', { year: 'numeric', timeZone });
  return new Date(time).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    timeZone,
    ...(year(time) !== year(now) && { year: 'numeric' }),
  });
}
/** "Thursday 14:00". A proof lasts days, never a week. */
const moment = (time: number): string =>
  `${new Date(time).toLocaleDateString('en-GB', { weekday: 'long' })} ${new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;

/** Connect works because of it. */
export const gives = ({ state }: { state: AccountSubscription['state'] }): boolean =>
  state === 'trial' || state === 'active' || state === 'grace' || state === 'cancelled';

const openStore = (store: 'apple' | 'google'): SubscriptionButton => ({
  does: store,
  label: `Open ${store === 'apple' ? 'the App Store' : 'Google Play'}`,
});

/** Somebody has the next step in the browser: to sign in, to pay, or both. */
export const inBrowser = (
  sub: AccountSubscription | null | undefined,
  status: AccountStatus | null | undefined,
): boolean => !!sub?.subscribing || status?.state === 'waiting' || status?.state === 'finishing';

export const browserRow = (unopened: boolean): SubscriptionRow =>
  unopened
    ? {
        id: 'browser',
        title: 'Your browser didn’t open',
        hint: 'Copy the link and open it in any browser on this computer.',
        warn: true,
        buttons: [
          { does: 'cancel', label: 'Cancel', tone: 'ghost' },
          { does: 'copy', label: 'Copy link' },
        ],
      }
    : {
        id: 'browser',
        title: 'Finish in your browser',
        hint: `${APP_NAME} continues here by itself.`,
        buttons: [
          { does: 'cancel', label: 'Cancel', tone: 'ghost' },
          { does: 'again', label: 'Open again' },
        ],
      };

const unconfirmed: SubscriptionRow = {
  id: 'pending',
  title: 'Not confirmed yet',
  hint: 'It can take a few minutes. Don’t pay again.',
  buttons: [{ does: 'check', label: 'Check again' }],
};
const silent = (hint?: string): SubscriptionRow => ({
  id: 'silent',
  title: 'Couldn’t check your subscription',
  hint,
  warn: true,
  buttons: [{ does: 'check', label: 'Retry' }],
});
const paused = (sub: Subscription | undefined): SubscriptionRow => ({
  id: 'failed',
  title: 'Connect is paused',
  hint: 'The payment didn’t go through. Tailscale and Cloudflare still work.',
  warn: true,
  buttons: [
    !sub || sub.store === 'web'
      ? { does: 'subscribe', label: 'Subscribe', tone: 'pri' }
      : { ...openStore(sub.store), tone: 'pri' },
  ],
});

function ends({ state, until, renews }: Subscription, now: number): string {
  const on = until === null ? undefined : day(until, now);
  if (state === 'trial' && renews) return on ? `Free until ${on}, then it renews.` : 'Renews automatically.';
  if (renews && state !== 'cancelled') return on ? `Renews on ${on}.` : 'Renews automatically.';
  return on ? `Works until ${on}. Nothing more is charged.` : 'Nothing more is charged.';
}

function one(sub: Subscription, now: number): SubscriptionRow {
  const { id, store, plan, state, until } = sub;
  const from = store === 'web' ? '' : ` Bought in ${store === 'apple' ? 'the App Store' : 'Google Play'}.`;
  const manage: SubscriptionButton = store === 'web' ? { does: 'manage', label: 'Manage' } : openStore(store);
  if (state === 'grace')
    return {
      id,
      title: 'Payment failed',
      hint: `${until === null ? 'Connect still works.' : `Connect works until ${day(until, now)}.`}${from}`,
      warn: true,
      buttons: [{ ...manage, ...(store === 'web' && { label: 'Update card' }), tone: 'pri' }],
    };
  return {
    id,
    title: state === 'cancelled' ? 'Cancelled' : PLANS[plan],
    hint: ends(sub, now) + from,
    buttons: [manage],
  };
}

/** Each of them takes money again. */
export const paidTwice = ({ subscriptions }: AccountSubscription): Subscription[] => {
  const renewing = subscriptions.filter((sub) => sub.renews && gives(sub));
  return renewing.length > 1 ? renewing : [];
};

/** Settings → Account → Cadre Connect. Empty: nothing to say. */
export function accountRows(sub: AccountSubscription, now: number, unopened = false): SubscriptionRow[] {
  if (sub.state === 'out') return [];
  if (sub.subscribing && !gives(sub) && sub.state !== 'pending') return [browserRow(unopened)];
  if (gives(sub)) {
    const twice = paidTwice(sub);
    const rows = twice.length
      ? [
          { id: 'twice', title: 'You’re paying twice', hint: 'Cancel one of them.', warn: true, buttons: [] },
          ...twice.map((each) => ({
            id: each.id,
            title: STORES[each.store],
            hint: `${PLANS[each.plan]}. ${ends(each, now)}`,
            buttons: [
              each.store === 'web' ? ({ does: 'manage', label: 'Cancel' } as const) : openStore(each.store),
            ],
          })),
        ]
      : sub.subscriptions
          .filter(gives)
          .slice(0, 1)
          .map((each) => one(each, now));
    return sub.silent ? [silent(worksUntil(sub)), ...rows] : rows;
  }
  if (sub.state === 'pending' || sub.paying === 'processing') return [unconfirmed];
  if (sub.silent || sub.state === 'unknown') return [silent(worksUntil(sub))];
  if (sub.state === 'failed') return [paused(sub.subscriptions[0])];
  if (sub.state === 'unread') return [];
  return [
    {
      id: 'none',
      title: 'No subscription in this account',
      hint: 'Bought it with another login? Sign in with that one.',
      buttons: [
        { does: 'switch', label: 'Switch account' },
        { does: 'subscribe', label: 'Subscribe', tone: 'pri' },
      ],
    },
  ];
}

const worksUntil = ({ until }: AccountSubscription) =>
  until === null ? undefined : `Connect works until ${moment(until)}.`;
const full = ({ devices }: AccountSubscription) => devices.length >= SUBSCRIPTION_DEVICES;

/** Settings → Remote & devices → Cadre Connect: what stands between the phones and this computer. */
export function connectRows(
  sub: AccountSubscription | null | undefined,
  connect: Pick<ConnectStatus, 'state' | 'needs'>,
  status: AccountStatus | null | undefined,
  unopened = false,
): SubscriptionRow[] {
  if (!sub || connect.state !== 'on') return [];
  const needs = connect.needs === 'account';
  if (gives(sub)) {
    const others = (phone?: WaitingPhone): SubscriptionRow => ({
      id: phone?.deviceId ?? 'here',
      title: phone ? `${phone.name} is not one of your three devices` : 'Not one of your three devices',
      hint: full(sub) ? 'Your subscription is used by other devices.' : undefined,
      warn: true,
      buttons: [
        phone
          ? { does: 'use', label: 'Use Connect on it' }
          : { does: 'use', label: 'Use Connect here', tone: 'pri' },
      ],
      ...(phone && { phone }),
    });
    const rows = sub.silent ? [silent(worksUntil(sub))] : [];
    // Nobody has to put a phone in order while its computer has no place either.
    if (sub.place === false) return [...rows, others()];
    return [...rows, ...sub.waiting.map(others)];
  }
  if (!needs) return [];
  if (sub.state !== 'pending' && inBrowser(sub, status)) return [browserRow(unopened)];
  if (sub.state === 'pending' || sub.paying === 'processing') return [unconfirmed];
  if (sub.silent || sub.state === 'unknown') return [silent(worksUntil(sub))];
  if (sub.state === 'failed') return [paused(sub.subscriptions[0])];
  if (sub.state === 'unread') return [];
  return [
    {
      id: 'needed',
      title: `${APP_NAME} Connect needs a subscription now`,
      hint: `Your phones stay paired. 14 days free for new subscribers, then ${PRICE}.`,
      warn: true,
      buttons: [{ does: 'subscribe', label: 'Subscribe', tone: 'pri' }],
    },
    {
      id: 'free',
      title: 'Free instead',
      hint: 'Tailscale or Cloudflare.',
      buttons: [{ does: 'free', label: 'Set up' }],
    },
  ];
}

/** What a phone needs before it gets its code. `go`: nothing. */
export type PairStep = 'go' | 'subscribe' | 'browser' | 'pending' | 'silent' | 'add' | 'replace' | 'wait';
export function pairStep(
  sub: AccountSubscription | null | undefined,
  status: AccountStatus | null | undefined,
): PairStep {
  if (!sub) return 'go';
  if (gives(sub)) {
    if (sub.place !== null) return sub.place ? 'go' : full(sub) ? 'replace' : 'add';
    return sub.silent ? 'silent' : 'wait';
  }
  if (sub.state === 'pending' || sub.paying === 'processing') return 'pending';
  if (inBrowser(sub, status)) return 'browser';
  if (sub.silent || sub.state === 'unknown') return 'silent';
  return sub.state === 'unread' ? 'wait' : 'subscribe';
}

/** Whether another device has to go for this phone, or without one for this computer. */
export const mustReplace = (sub: AccountSubscription, phone?: WaitingPhone): boolean =>
  full(sub) &&
  (phone ? sub.waiting.some(({ deviceId }) => deviceId === phone.deviceId) : sub.place === false);

/** The phone that came after `before` and found all places taken. */
export const newPhone = (sub: AccountSubscription, before: string[]): WaitingPhone | undefined =>
  sub.place && full(sub) ? sub.waiting.find(({ deviceId }) => !before.includes(deviceId)) : undefined;

const KINDS: Record<DeviceSystem, string> = {
  macos: 'Mac',
  windows: 'Windows computer',
  linux: 'Linux computer',
  ios: 'iPhone',
  android: 'Android phone',
};
export interface DeviceRow {
  id: string;
  name: string;
  added: string;
  here: boolean;
}
/** The devices by name. Two with the same name that were added the same day get a number. */
export function deviceRows(devices: SubscriptionDevice[], now: number): DeviceRow[] {
  const rows = devices.map(({ id, system, added, name, here }) => ({
    id,
    name: here
      ? system === 'macos'
        ? 'This Mac'
        : 'This computer'
      : (name ?? (system ? KINDS[system] : 'Device')),
    // The service counts in days of its own, not of this time zone.
    added: `Added ${day(added, now, 'UTC')}`,
    here: !!here,
  }));
  const same = (a: DeviceRow) => rows.filter((b) => b.name === a.name && b.added === a.added);
  return rows.map((row) => {
    const twins = same(row);
    return twins.length > 1 ? { ...row, name: `${row.name} (${twins.indexOf(row) + 1})` } : row;
  });
}

/** The question before somebody signs out, if that ends something. */
export const signOutCosts = (sub: AccountSubscription | null | undefined) =>
  sub && gives(sub) && sub.place
    ? {
        title: 'Sign out?',
        body: 'If you stay signed out, phones lose Connect on this computer within three days. Your subscription goes on.',
      }
    : undefined;
