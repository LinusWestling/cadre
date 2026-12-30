import { APP_SLUG } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ProfileMenu } from './ProfileMenu.tsx';

vi.mock('../state/app.tsx', () => ({
  useApp: () => ({ api: { app: { hostname: 'private-host' } }, repo: { id: 'private-repo' } }),
}));
vi.mock('../state/update.ts', () => ({ useUpdate: () => ({ state: 'idle' }) }));
vi.mock('../state/desktop.ts', () => ({ desktop: undefined, hint: (key: string) => key }));
vi.mock('../state/overlays.ts', () => ({ overlays: {} }));
vi.mock('../domains/settings/ThemeControl.tsx', () => ({ ThemeControl: () => null }));

it('ends the profile menu with a new GitHub issue link without workspace or device details', () => {
  const html = renderToStaticMarkup(createElement(ProfileMenu, { onClose: vi.fn() }));
  const link = html.match(/<a [^>]+>.*?Report an issue.*?<\/a>/)?.[0];
  expect(link).toContain(`href="https://github.com/LinusWestling/${APP_SLUG}/issues/new"`);
  expect(link).toContain('target="_blank"');
  expect(link).toContain('rel="noopener noreferrer"');
  expect(html.lastIndexOf('Report an issue')).toBeGreaterThan(html.lastIndexOf('</button>'));
});
