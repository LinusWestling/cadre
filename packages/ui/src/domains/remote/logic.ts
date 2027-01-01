import { APP_NAME, type ConnectPlan, type ConnectStatus } from '@aieditor/shared';

/** A subscription can exist while the desktop still blocks delivery. */
export function pushStatus(subscribed: boolean, allowed?: boolean) {
  if (!subscribed) return 'off';
  return allowed ? 'on' : 'pending';
}

type Tone = 'ok' | 'run' | 'warn' | 'idle';

/** What the desktop says about Connect while it is on. */
export function connectSummary(s: ConnectStatus): { title: string; text: string; tone: Tone } {
  if (s.needsPlan)
    return {
      title: 'Connect needs an active subscription',
      text: 'Your phones stay paired and connect again when it is active.',
      tone: 'warn',
    };
  if (s.link === 'idle')
    return {
      title: 'Connect is on',
      text: 'Pair a phone to reach this computer from anywhere.',
      tone: 'idle',
    };
  if (s.link === 'ready')
    return {
      title: 'Connect is on',
      text: `Your ${s.phones === 1 ? 'phone' : 'phones'} can reach this computer while it is awake and online.`,
      tone: 'ok',
    };
  if (s.link === 'connecting')
    return { title: 'Connecting…', text: 'This takes a few seconds.', tone: 'run' };
  return {
    title: 'Not connected',
    text: 'Check the internet connection. It is tried again by itself.',
    tone: 'warn',
  };
}

/** Why an open QR ended, in words for the person holding the phone. */
export const connectPairingEnd = {
  expired: 'This code is no longer valid. Show a new one.',
  tampered: 'Something other than your phone answered. Nothing was paired. Show a new code and try again.',
  failed: `The phone could not be paired. Show a new code and try again, or restart ${APP_NAME}.`,
};

const CANCEL = {
  app_store: 'in the App Store on your iPhone',
  play_store: 'in Google Play on your phone',
  rc_billing: 'through the link in your receipt email',
};
const cancelAt = (store: ConnectPlan['store']) => (store ? CANCEL[store] : 'where you bought it');

/** What a subscriber has to hear before Connect is turned off. `undefined`: the relay has not answered, or cannot. */
export function turnOffWarning(plan: ConnectPlan | undefined): string | null {
  switch (plan?.access) {
    case 'free':
    case 'inactive':
      return null;
    case 'active':
    case 'pending':
      return `This does not cancel your subscription. Cancel it ${cancelAt(plan.store)}, or it keeps renewing.`;
    default:
      return 'If you have a Connect subscription, this does not cancel it. Cancel it where you bought it.';
  }
}

/** The store's own page for a subscription. None for the checkout in the browser: its receipt has the link. */
export const manageUrl = (store: ConnectPlan['store']): string | null =>
  store === 'app_store'
    ? 'https://apps.apple.com/account/subscriptions'
    : store === 'play_store'
      ? 'https://play.google.com/store/account/subscriptions'
      : null;

/** The relay does not tell a trial from a paid period, so neither does this. */
export function subscriptionText(plan: ConnectPlan): string {
  const until = plan.until
    ? `Active until ${new Date(plan.until).toLocaleDateString(undefined, { dateStyle: 'medium' })}. `
    : '';
  return `${until}Change or cancel it ${cancelAt(plan.store)}.`;
}

/** `pending` is a failed renewal, a pause or a payment on its way. The relay does not say which. */
export const problemText = (plan: ConnectPlan): string =>
  `The payment hasn’t gone through, or the subscription is paused. Check it ${cancelAt(plan.store)}.`;

/** The three prices exist in these currencies. Euro where it is used, US dollars everywhere else. */
export function checkoutCurrency(locale: string): 'SEK' | 'EUR' | 'USD' {
  const euro = 'AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK'.split(' ');
  try {
    const { region } = new Intl.Locale(locale).maximize();
    return region === 'SE' ? 'SEK' : euro.includes(region ?? '') ? 'EUR' : 'USD';
  } catch {
    return 'USD';
  }
}
