import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { SettingsPage } from './SettingsPage.tsx';

let settings = 'integrations';
let choice: boolean | null | undefined;
vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ api: {} }) }));
vi.mock('../../state/update.ts', () => ({ useUpdate: () => ({ state: 'none' }) }));
vi.mock('../../state/overlays.ts', () => ({ overlays: {}, useOverlays: () => ({ settings }) }));
vi.mock('./IntegrationsSettings.tsx', () => ({ IntegrationsSettings: () => null }));
vi.mock('../../domains/settings/CrashReports.tsx', () => ({
  CrashReportSettings: () => null,
  useCrashReportChoice: () => choice,
}));
it.each([
  ['integrations', 'Integrations'],
  ['remote', 'Remote &amp; devices'],
])('renders one shared heading for %s', (id, title) => {
  settings = id;
  const html = renderToStaticMarkup(createElement(SettingsPage, { remote: null }));
  expect(html.match(/class="settings-hd"/g)).toHaveLength(1);
  expect(html).toContain(`<header class="settings-hd"><h2>${title}</h2></header>`);
});

it.each([
  ['a build without crash reports', undefined, false],
  ['an unanswered question', null, true],
  ['reports switched off', false, true],
])('lists the Privacy page only where it has a switch: %s', (_build, saved, listed) => {
  choice = saved;
  const html = renderToStaticMarkup(createElement(SettingsPage, { remote: null }));
  expect(html.includes('<span>Privacy</span>')).toBe(listed);
});
