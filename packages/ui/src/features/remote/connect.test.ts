import {
  type AccountSubscription,
  APP_NAME,
  buildConnectQr,
  type ConnectPlan,
  type ConnectStatus,
  newConnectSecret,
  type PairedDevice,
  type PendingPairing,
} from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { FakeApi } from '../../../test/support/fakeApi.ts';
import { subscription, threeDevices } from '../../../test/support/subscription.ts';
import {
  checkoutCurrency,
  connectSummary,
  manageUrl,
  problemText,
  subscriptionText,
  turnOffWarning,
} from '../../domains/remote/logic.ts';
import { ConnectAccessRow, ConnectSettings, TurnOffModal } from './ConnectSettings.tsx';
import { addComputer, needsAccount } from './logic.ts';
import { PairConnect } from './PairPhone.tsx';
import { PairSubscribe } from './PairSubscribe.tsx';
import { PairWords } from './PairWords.tsx';
import { QrCode } from './QrCode.tsx';

const app = vi.hoisted(() => ({
  api: { call: vi.fn(() => new Promise(() => {})), on: () => () => {} },
  toast: vi.fn(),
  loading: false,
  error: undefined as Error | undefined,
  busy: false,
  plan: undefined as ConnectPlan | undefined,
  sub: undefined as AccountSubscription | null | undefined,
}));
vi.mock('../../domains/account/data.ts', () => ({
  useSubscription: () => ({ sub: app.sub, status: undefined, unopened: undefined, flow: {} }),
}));
vi.mock('../../domains/remote/data.ts', async (original) => ({
  ...(await original<typeof import('../../domains/remote/data.ts')>()),
  usePendingPairings: () => [],
  useConnectPlan: () => ({ data: app.plan, loading: app.loading, error: app.error, reload: () => {} }),
}));
vi.mock('../../api/action.ts', () => ({ useAction: () => [vi.fn(), app.busy] }));
afterEach(() => {
  app.plan = undefined;
  app.sub = undefined;
  app.loading = false;
  app.error = undefined;
  app.busy = false;
});
vi.mock('../../state/app.tsx', () => ({ useApp: () => app }));
vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({ ...app, conn: 'open' }) }));

const status = (over: Partial<ConnectStatus> = {}): ConnectStatus => ({
  state: 'on',
  link: 'ready',
  needsPlan: false,
  phones: 1,
  maxPhones: 5,
  ...over,
});
const render = (data: ConnectStatus | null, error?: Error) =>
  renderToStaticMarkup(createElement(ConnectSettings, { data, error, reload: () => {}, onPair: () => {} }));

it('leaves turning on and pairing to Pair phone, and has no word of payment while no subscription is needed', () => {
  const off = render(status({ state: 'off', link: 'idle', phones: 0 }));
  expect(off).toContain('aria-expanded="false"');
  for (const html of [off, render(status()), render(status({ link: 'offline' }))])
    expect(html).not.toMatch(/subscription|Annual|Monthly|>Turn on|>Pair /i);
  expect(app.api.call).not.toHaveBeenCalled();
});

it('offers Monthly and Annual only when the relay asks for a subscription, and no pairing', () => {
  app.plan = { access: 'inactive' };
  const html = render(status({ needsPlan: true, link: 'offline' }));
  expect(html).toMatch(/Subscription required/);
  expect(html).toMatch(/Annual/);
  expect(html).toMatch(/Monthly/);
  expect(html).not.toContain('connect-pair');
});

it('warns before Connect is turned off that the subscription goes on, and says where to cancel it', () => {
  for (const [store, where] of [
    ['app_store', 'App Store'],
    ['play_store', 'Google Play'],
    ['rc_billing', 'receipt'],
    [undefined, 'where you bought it'],
  ] as const) {
    const text = turnOffWarning({ access: 'active', ...(store ? { store } : {}) });
    expect(text).toContain('does not cancel your subscription');
    expect(text).toContain(where);
    expect(text).not.toContain('iPhone');
  }
  expect(turnOffWarning({ access: 'pending' })).toContain('does not cancel');
  // No answer is not "no subscription".
  for (const plan of [undefined, { access: 'unavailable' } as const])
    expect(turnOffWarning(plan)).toContain('If you have a Connect subscription');
  expect(turnOffWarning({ access: 'free' })).toBeNull();
  expect(turnOffWarning({ access: 'inactive' })).toBeNull();
  const modal = (warning: string | null) =>
    renderToStaticMarkup(
      createElement(TurnOffModal, {
        title: 'Turn Connect off?',
        body: 'Every phone is removed.',
        warning,
        confirmLabel: 'Turn off',
        onConfirm: () => {},
        onCancel: () => {},
      }),
    );
  expect(modal('It keeps renewing.')).toContain('It keeps renewing.');
  expect(modal(null)).not.toContain('role="status"');
});

it('sells nothing beside a subscription that gives no access, and links to the store that has it', () => {
  app.plan = { access: 'pending', store: 'play_store' };
  const html = render(status({ needsPlan: true, link: 'offline' }));
  expect(html).toContain('Subscription needs attention');
  expect(html).toContain(manageUrl('play_store'));
  expect(html).not.toMatch(/Annual|Monthly|being processed|pending/i);
  expect(problemText({ access: 'pending' })).toContain('where you bought it');
  app.plan = { access: 'inactive' };
  const offer = render(status({ needsPlan: true, link: 'offline' }));
  expect(offer).toMatch(/14 days free for new subscribers/);
  expect(offer).toMatch(/Annual/);
  app.plan = undefined;
});

it.each([true, false])(
  'offers no purchase on a missing or stale read and retries failures (needed %s)',
  (needsPlan) => {
    const view = () => render(status({ needsPlan }));
    expect(view()).not.toMatch(/Annual|Monthly/);
    app.loading = true;
    app.plan = { access: 'inactive' };
    expect(view()).not.toMatch(/Annual|Monthly/);
    app.loading = false;
    app.plan = { access: 'unavailable' };
    expect(view()).toContain('Retry');
    expect(view()).not.toMatch(/Annual|Monthly/);
    app.plan = undefined;
    app.error = Error('Read failed');
    expect(view()).toContain('Retry');
    expect(view()).not.toMatch(/Annual|Monthly/);
  },
);

it.each(['active', 'pending', 'free'] as const)('trusts a %s plan over a stale requirement', (access) => {
  app.plan = { access, store: 'app_store' };
  const html = render(status({ needsPlan: true, link: 'offline' }));
  expect(html).not.toMatch(/Annual|Monthly|Subscription required/);
  if (access !== 'free') expect(html).toContain(manageUrl('app_store'));
});

it('keeps the pairing code open while Connect asks for a subscription: the phone can buy it', () => {
  app.plan = { access: 'inactive' };
  const html = renderToStaticMarkup(
    createElement(PairConnect, {
      status: status({ needsPlan: true, pairing: 'joined' }),
      onBack: () => {},
      onDone: () => {},
    }),
  );
  expect(html).toContain('14 days free');
  expect(html).toContain('data-testid="pair-panel"');
  expect(html).toContain('Phone found');
});

it('says until when Connect is active, without calling a trial paid', () => {
  const text = subscriptionText({ access: 'active', until: 1_900_000_000_000, store: 'play_store' });
  expect(text).toMatch(/^Active until .*2030.*Google Play/);
  expect(subscriptionText({ access: 'active' })).toBe('Change or cancel it where you bought it.');
});

it('explains a missing password store and an account that moved away, with a way forward', () => {
  const locked = render(status({ state: 'no-storage', phones: 0 }));
  expect(locked).toContain('password store');
  expect(locked).toContain('Retry');
  const gone = render(status({ state: 'gone' }));
  expect(gone).toContain('Connect was moved or removed');
  expect(gone).toContain('Pair your phones again');
});

it('shows nothing without the desktop app, and the reason when the status could not be read', () => {
  expect(render(null)).toBe('');
  expect(render(null, new Error('Not now'))).toContain('Not now');
});

it('shows the access of a Connect phone, and nothing for another device', () => {
  const device = { id: 'd', name: 'My iPhone', kind: 'installed-app', createdAt: '' } as PairedDevice;
  const row = (connect?: PairedDevice['connect']) =>
    renderToStaticMarkup(createElement(ConnectAccessRow, { device: { ...device, connect } }));
  expect(row()).toBe('');
  expect(row({ access: 'full', locked: false })).toContain('Same access as a phone on your own network');
  expect(row({ access: 'limited', locked: true })).toContain('Read, reply and stop');
  expect(row({ access: 'limited', locked: true })).not.toContain('switch to Full');
  const limited = { access: 'limited', locked: false } as const;
  expect(row(limited)).toContain('switch to Full');
  app.busy = true;
  expect(row(limited)).toMatch(/<fieldset[^>]*disabled/);
  expect(row(limited)).toMatch(/<button[^>]*disabled/);
  device.revokePending = true;
  expect(row(limited)).toBe('');
});

it('explains the grant before comparing words', () => {
  const pairing: PendingPairing = {
    pairingId: 'id',
    kind: 'installed-app',
    deviceName: 'Phone',
    words: ['one', 'two', 'three'],
    expiresAt: '',
  };
  const html = renderToStaticMarkup(createElement(PairWords, { pairing, busy: false, answer: vi.fn() }));
  expect(html).toContain('full access');
});

it('draws the pairing QR without repeating its secret in the page', () => {
  const secret = newConnectSecret();
  const text = buildConnectQr({ object: 'a'.repeat(64), desktop: `12D3KooW${'a'.repeat(44)}`, secret });
  const html = renderToStaticMarkup(createElement(QrCode, { text }));
  expect(html).toContain('<path');
  expect(html).not.toContain(secret);
  expect(html).not.toContain(text.slice(0, 16));
});

it('says the state in plain words', () => {
  expect(connectSummary(status({ link: 'idle', phones: 0 })).tone).toBe('idle');
  expect(connectSummary(status({ link: 'ready', phones: 2 })).tone).toBe('ok');
  expect(connectSummary(status({ link: 'connecting' })).title).toBe('Connecting…');
  expect(connectSummary(status({ link: 'offline' })).title).toBe('Not connected');
});

it('picks the currency of the region', () => {
  expect(['sv-SE', 'sv', 'de-DE', 'fi', 'en-IE', 'en-US', 'en-GB', 'ja', '!'].map(checkoutCurrency)).toEqual([
    'SEK',
    'SEK',
    'EUR',
    'EUR',
    'EUR',
    'USD',
    'USD',
    'USD',
    'USD',
  ]);
});

it('leaves selling to the account once Connect asks for its subscription', () => {
  app.plan = { access: 'inactive' };
  app.sub = subscription({ state: 'none' });
  const html = render(status({ needsPlan: true, needs: 'account', link: 'offline' }));
  expect(html).toContain(`${APP_NAME} Connect needs a subscription now`);
  expect(html).toContain('Free instead');
  expect(html).not.toMatch(/Annual|Monthly|Subscription required/);
  // Nobody offers a second subscription beside one that gives access.
  app.sub = subscription({ state: 'active', place: true });
  app.plan = { access: 'active' };
  expect(render(status())).not.toMatch(/subscription|where you bought it/i);
});

it('asks Connect for nothing more before pairing while nothing is sold', async () => {
  const api = new FakeApi();
  const plan = (said: ConnectPlan) => api.answer('connect.plan', () => said);
  api.setState('open');
  // Looking at the account can ask for a password, or take as long as the network does.
  api.answer('account.refresh', () => new Promise(() => {})).answer('account.subscription', () => null);
  expect(await needsAccount(api)).toBe(false);
  expect(api.calls.map(({ method }) => method)).toEqual(['account.subscription']);
  api.answer('account.refresh', () => null);
  api.answer('account.subscription', () => subscription({ state: 'out' }));
  plan({ access: 'free' });
  expect(await needsAccount(api)).toBe(false);
  plan({ access: 'unavailable', needs: 'account' });
  expect(await needsAccount(api)).toBe(true);
  // Pairing itself needs no subscription, so no answer never stops it.
  api.answer('connect.plan', () => Promise.reject(new Error('offline')));
  expect(await needsAccount(api)).toBe(false);
});

it('adds this computer before the code, and never waits for a place that it did not get', async () => {
  const api = new FakeApi();
  api.setState('open');
  const said = (over: Partial<AccountSubscription>) =>
    api.answer('account.devices.add', () => subscription({ state: 'active', ...over }));
  said({ place: true, devices: threeDevices });
  expect(await addComputer(api)).toBe(true);
  // All places are taken. The list that came back leads to the question which one goes.
  said({ place: false, devices: threeDevices });
  expect(await addComputer(api)).toBe(true);
  said({ place: false, devices: threeDevices.slice(1) });
  await expect(addComputer(api)).rejects.toThrow('wasn’t added');
  api.answer('account.devices.add', () => Promise.reject(new Error('offline')));
  await expect(addComputer(api)).rejects.toThrow('offline');
});

it.each([
  [
    'subscribe',
    { state: 'out' },
    [
      /Connect needs a subscription</,
      /14 days free for new subscribers, then \$39.99 a year or \$4.99 a month. For three devices: computers and phones together./,
      /Already subscribed\?/,
      /Use Tailscale or Cloudflare/,
      />Subscribe</,
    ],
  ],
  [
    'browser',
    { state: 'none', subscribing: true },
    [/Finish in your browser/, / continues here by itself./, />Cancel</, />Open again</],
  ],
  ['pending', { state: 'pending' }, [/Not confirmed yet/, /Don’t pay again/, />Check again</]],
  ['silent', { state: 'unread', silent: true }, [/Couldn’t check your subscription/, />Retry</]],
  ['replace', { state: 'active', place: false }, [/You already have three devices/]],
] as const)('before the code: %s', (step, sub, texts) => {
  const here = { sub: subscription(sub), status: undefined, unopened: undefined, flow: {} as never };
  const html = renderToStaticMarkup(
    createElement(PairSubscribe, { step, here, onOther: () => {}, onClose: () => {} }),
  );
  for (const text of texts) expect(html).toMatch(text);
  if (step !== 'subscribe') expect(html).not.toContain('>Subscribe<');
});
