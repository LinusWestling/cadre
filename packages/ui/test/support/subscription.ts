import type { AccountSubscription, Subscription } from '@aieditor/shared';

/** A subscription as the daemon tells it. By default nobody is signed in. */
export const subscription = (over: Partial<AccountSubscription> = {}): AccountSubscription => ({
  state: 'out',
  subscriptions: [],
  paying: null,
  devices: [],
  place: null,
  waiting: [],
  until: null,
  silent: false,
  subscribing: false,
  ...over,
});
export const bought = (over: Partial<Subscription> = {}): Subscription => ({
  id: 'sub_1',
  store: 'web',
  plan: 'yearly',
  state: 'active',
  until: new Date(2028, 0, 16, 12).getTime(),
  renews: true,
  ...over,
});
/** Of one account, or of any on the given day. */
export const on = (d: number, month = 0, year = 2027) => new Date(year, month, d, 12).getTime();
/** The day of the service, which counts in its own. */
export const added = (d: number, month = 0) => Date.UTC(2027, month, d);
export const threeDevices: AccountSubscription['devices'] = [
  { id: 'mac', system: 'macos', added: added(2), here: true },
  { id: 'alex', system: 'ios', added: added(2), name: 'Alex’s iPhone' },
  { id: 'pixel', system: 'android', added: added(5), name: 'Pixel 10' },
];
