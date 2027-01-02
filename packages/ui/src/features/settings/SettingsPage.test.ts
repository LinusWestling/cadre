import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { SettingsPage } from './SettingsPage.tsx';

let settings = 'integrations';
vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ api: {} }) }));
const account = vi.hoisted(() => ({ shown: undefined as object | undefined, settled: true }));
vi.mock('../../domains/account/data.ts', () => ({
  useAccount: () => ({ ...account, flow: { here: () => ({ arrived: 0, looked: true }) } }),
}));
vi.mock('../../api/action.ts', () => ({ useAction: () => [() => {}, false] }));
vi.mock('../../state/update.ts', () => ({ useUpdate: () => ({ state: 'none' }) }));
vi.mock('../../state/overlays.ts', () => ({ overlays: {}, useOverlays: () => ({ settings }) }));
vi.mock('./IntegrationsSettings.tsx', () => ({ IntegrationsSettings: () => null }));
it.each([
  ['integrations', 'Integrations'],
  ['remote', 'Remote &amp; devices'],
])('renders one shared heading for %s', (id, title) => {
  settings = id;
  const html = renderToStaticMarkup(createElement(SettingsPage, { remote: null }));
  expect(html.match(/class="settings-hd"/g)).toHaveLength(1);
  expect(html).toContain(`<header class="settings-hd"><h2>${title}</h2></header>`);
});

it('says nothing about accounts while there is nothing to show', () => {
  const render = () => renderToStaticMarkup(createElement(SettingsPage, { remote: null }));
  for (const id of ['integrations', 'account']) {
    settings = id;
    expect(render()).not.toContain('Account');
  }
  // The compact picker names no other section either.
  expect(render()).toContain('<option value="account" hidden="" selected=""></option>');
});

it('shows the account before Appearance, with the address as text', () => {
  settings = 'account';
  account.shown = {
    status: { state: 'in', available: true },
    row: { title: 'a•••@<b>example.com', address: true, hint: 'Google', buttons: [] },
  };
  const html = renderToStaticMarkup(createElement(SettingsPage, { remote: null }));
  account.shown = undefined;
  expect(html).toContain('<header class="settings-hd"><h2>Account</h2></header>');
  expect(html.indexOf('>Account<')).toBeLessThan(html.indexOf('>Appearance<'));
  expect(html).toContain('a•••@&lt;b&gt;example.com</bdi>');
  expect(html).toContain('Delete account');
});
