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
  ['integrations', 'Tools &amp; guidance', 'Integrations'],
  ['remote', 'Devices', 'Remote &amp; devices'],
])('renders one shared heading for %s', (id, group, title) => {
  settings = id;
  const html = renderToStaticMarkup(createElement(SettingsPage, { remote: null }));
  expect(html.match(/class="settings-hd"/g)).toHaveLength(1);
  expect(html).toContain(`class="settings-path">${group} / ${title}</span><h2>${title}</h2>`);
});
