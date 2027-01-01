import {
  buildConnectQr,
  type ConnectPlan,
  type ConnectStatus,
  newConnectSecret,
  type PairedDevice,
} from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import {
  checkoutCurrency,
  connectSummary,
  manageUrl,
  problemText,
  subscriptionText,
  turnOffWarning,
} from '../../domains/remote/logic.ts';
import { ConnectAccessRow, ConnectSettings, TurnOffModal } from './ConnectSettings.tsx';
import { PairConnect } from './PairPhone.tsx';
import { QrCode } from './QrCode.tsx';

const app = vi.hoisted(() => ({
  api: { call: vi.fn(() => new Promise(() => {})), on: () => () => {} },
  toast: vi.fn(),
  plan: undefined as ConnectPlan | undefined,
}));
vi.mock('../../domains/remote/data.ts', async (original) => ({
  ...(await original<typeof import('../../domains/remote/data.ts')>()),
  useConnectPlan: () => ({ data: app.plan, loading: false, reload: () => {} }),
}));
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
  renderToStaticMarkup(createElement(ConnectSettings, { data, error, reload: () => {} }));

it('leaves turning on and pairing to Pair phone, and has no word of payment while no subscription is needed', () => {
  const off = render(status({ state: 'off', link: 'idle', phones: 0 }));
  expect(off).toContain('Move Connect from another computer');
  for (const html of [off, render(status()), render(status({ link: 'offline' }))])
    expect(html).not.toMatch(/subscription|Annual|Monthly|>Turn on|>Pair /i);
  expect(app.api.call).not.toHaveBeenCalled();
});

it('offers Monthly and Annual only when the relay asks for a subscription, and no pairing', () => {
  const html = render(status({ needsPlan: true, link: 'offline' }));
  expect(html).toMatch(/Connect needs an active subscription/);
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
  expect(offer).toMatch(/New subscribers get 14 days free/);
  expect(offer).toMatch(/Annual/);
  app.plan = undefined;
});

it('keeps the pairing code open while Connect asks for a subscription: the phone can buy it', () => {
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
  expect(locked).toContain('Try again');
  const gone = render(status({ state: 'gone' }));
  expect(gone).toContain('moved to another computer');
  expect(gone).toContain('Pair them again');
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
  expect(row({ access: 'full', locked: false })).toContain('same as a phone on your own network');
  expect(row({ access: 'limited', locked: true })).toContain('Read, reply and stop');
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
  expect(connectSummary(status({ link: 'idle', phones: 0 })).text).toContain('Pair a phone');
  expect(connectSummary(status({ link: 'ready', phones: 2 })).text).toContain('Your phones can reach');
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
