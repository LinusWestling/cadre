import { APP_SLUG } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { SETTINGS_SECTIONS } from '../state/settingsSections.ts';
import { ProfileMenu } from './ProfileMenu.tsx';

const shown = vi.hoisted(() => ({
  update: { state: 'none' } as { state: string; version?: string },
  devices: { list: [] as object[], loading: false, error: undefined as Error | undefined },
}));
vi.mock('../state/app.tsx', () => ({
  useApp: () => ({ api: { app: { hostname: 'private-host' } }, repo: { id: 'private-repo' } }),
}));
vi.mock('../state/update.ts', () => ({ useUpdate: () => shown.update }));
vi.mock('../state/desktop.ts', () => ({ desktop: undefined, hint: (key: string) => key }));
vi.mock('../state/overlays.ts', () => ({ overlays: {} }));
vi.mock('../domains/remote/data.ts', () => ({ useDevices: () => shown.devices }));
vi.mock('../domains/settings/QuickAppearance.tsx', () => ({ QuickAppearance: () => 'Quick look' }));

const render = () => renderToStaticMarkup(createElement(ProfileMenu, { onClose: vi.fn() }));

beforeEach(() => {
  shown.update = { state: 'none' };
  shown.devices = { list: [], loading: false, error: undefined };
});

it('ends the profile menu with a new GitHub issue link without workspace or device details', () => {
  const html = render();
  const link = html.match(/<a [^>]+>.*?Report an issue.*?<\/a>/)?.[0];
  expect(link).toContain(`href="https://github.com/LinusWestling/${APP_SLUG}/issues/new"`);
  expect(link).toContain('target="_blank"');
  expect(link).toContain('rel="noopener noreferrer"');
  expect(html.lastIndexOf('Report an issue')).toBeGreaterThan(html.lastIndexOf('</button>'));
});

it('opens on appearance and leaves the settings sections to Settings', () => {
  const html = render();
  expect(html).toContain('Quick look');
  for (const [id, , label] of SETTINGS_SECTIONS) if (id !== 'faq') expect(html).not.toContain(label);
});

it('shows the ready version in place of the update check', () => {
  expect(render()).toContain('Check for updates');
  shown.update = { state: 'downloaded', version: '1.0.24' };
  expect(render()).toContain('1.0.24 ready');
  expect(render()).not.toContain('Check for updates');
});

it('offers pairing only when the device list is known to be empty', () => {
  expect(render()).toContain('Pair a phone');
  for (const devices of [
    { list: [{}], loading: false, error: undefined },
    { list: [], loading: true, error: undefined },
    { list: [], loading: false, error: new Error('offline') },
  ]) {
    shown.devices = devices;
    expect(render()).toContain('Devices');
    expect(render()).not.toContain('Pair a phone');
  }
});
