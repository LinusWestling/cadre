import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { SettingsPage } from './SettingsPage.tsx';

let settings = 'integrations';
vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ api: {} }) }));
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
