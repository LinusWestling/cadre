import { buildConnectQr, type ConnectStatus, newConnectSecret, type PairedDevice } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { checkoutCurrency, connectSummary } from '../../domains/remote/logic.ts';
import { ConnectAccessRow, ConnectSettings } from './ConnectSettings.tsx';
import { QrCode } from './QrCode.tsx';

const app = vi.hoisted(() => ({
  api: { call: vi.fn(() => new Promise(() => {})), on: () => () => {} },
  toast: vi.fn(),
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

it('shows one button when off, and no word of payment while no subscription is needed', () => {
  const off = render(status({ state: 'off', link: 'idle', phones: 0 }));
  expect(off).toContain('Turn on');
  expect(off).toContain('Move Connect from another computer');
  for (const html of [off, render(status()), render(status({ link: 'offline' }))])
    expect(html).not.toMatch(/subscription|Annual|Monthly/i);
  expect(app.api.call).not.toHaveBeenCalled();
});

it('offers Monthly and Annual only when the relay asks for a subscription, and no pairing', () => {
  const html = render(status({ needsPlan: true, link: 'offline' }));
  expect(html).toMatch(/A subscription is needed/);
  expect(html).toMatch(/Annual/);
  expect(html).toMatch(/Monthly/);
  expect(html).not.toContain('connect-pair');
});

it('explains a missing password store and an account that moved away, with a way forward', () => {
  const locked = render(status({ state: 'no-storage', phones: 0 }));
  expect(locked).toContain('password store');
  expect(locked).toContain('Try again');
  const gone = render(status({ state: 'gone' }));
  expect(gone).toContain('moved to another computer');
  expect(gone).toContain('Turn on again');
});

it('shows nothing without the desktop app, and the reason when the status could not be read', () => {
  expect(render(null)).toBe('');
  expect(render(null, new Error('Not now'))).toContain('Not now');
});

it('stops offering another phone at the limit', () => {
  expect(render(status({ phones: 5 }))).toMatch(/<button[^>]*disabled=""[^>]*>Pair another phone/);
  expect(render(status({ phones: 4 }))).not.toMatch(/<button[^>]*disabled=""[^>]*>Pair another phone/);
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
  const html = renderToStaticMarkup(createElement(QrCode, { text, secret: true }));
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
