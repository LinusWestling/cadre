import type { PairedDevice } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { useDevices } from '../../domains/remote/data.ts';
import { Phones } from './Phones.tsx';

const now = Date.parse('2026-02-02T10:00:00Z');
vi.mock('../../domains/remote/data.ts', async (original) => ({
  ...(await original<typeof import('../../domains/remote/data.ts')>()),
  useDevices: vi.fn(),
}));
vi.mock('../../design/hooks/useNow.ts', () => ({ useNow: () => now }));
vi.mock('../../state/app.tsx', () => ({ useApp: () => ({}) }));
vi.mock('../../api/action.ts', () => ({ useAction: () => [vi.fn(), false] }));
vi.mock('../../api/savedSwitch.ts', () => ({
  useSavedSwitch: (_: string, on: boolean) => ({ on, flip: vi.fn() }),
}));

const phone: PairedDevice = {
  id: 'one',
  name: 'Android phone',
  kind: 'installed-app',
  createdAt: '2026-02-01T10:00:00Z',
  lastSeenAt: '2026-02-02T09:23:00Z',
  notificationsAllowed: true,
  push: true,
  connected: false,
};
function render(list: PairedDevice[], state: Partial<ReturnType<typeof useDevices>> = {}, settings = false) {
  vi.mocked(useDevices).mockReturnValue({
    list,
    error: undefined,
    loading: false,
    reload: vi.fn(),
    ...state,
  });
  return renderToStaticMarkup(
    createElement(Phones, { onPair: vi.fn(), ...(settings ? {} : { onClose: vi.fn() }) }),
  );
}

it('keeps pairing distinct from current activity and notification permission on each phone', () => {
  const html = render([
    phone,
    { ...phone, id: 'two', name: 'Work phone', connected: true, notificationsAllowed: false },
  ]);
  expect(html).toMatch(/Android phone.*Last seen 37 min ago.*Paired.*>On<.*aria-checked="true"/);
  expect(html).toMatch(/Work phone.*Connected now.*Paired.*>Off<.*aria-checked="false"/);
  expect(html).toContain('Connection settings');
  expect(html).toContain('Pair phone');
  expect(html).not.toMatch(/iPhone|Push registered|Unpair|Tailscale|Advanced/);
});

it('distinguishes a recent disconnect from a phone without a recorded visit', () => {
  expect(render([{ ...phone, lastSeenAt: new Date(now - 5000).toISOString() }])).toContain(
    'Last seen just now',
  );
  expect(render([{ ...phone, lastSeenAt: '2026-02-02T07:40:00Z' }])).toContain('Last seen 2 hr ago');
  const { lastSeenAt, ...unseen } = phone;
  expect(render([unseen])).toContain('Never seen');
});

it('flags missing push registration only when allowed, without guessing the platform', () => {
  const html = render([{ ...phone, push: false }]);
  expect(html).toMatch(/Check phone.*aria-checked="true"/);
  expect(html).not.toContain('iPhone');
  expect(render([{ ...phone, push: false, notificationsAllowed: false }])).not.toContain('Check phone');
});

it('keeps access controls in Settings and offers retry for a failed removal', () => {
  const device = { ...phone, connect: { access: 'full' as const, locked: false } };
  expect(render([device])).not.toContain('connect-access');
  expect(render([device], {}, true)).toContain('connect-access');
  const pending = render([{ ...device, revokePending: true }]);
  expect(pending).toContain('Retry unpairing');
  expect(pending).not.toMatch(/>Paired|role="switch"/);
});

it('only shows an empty list after a successful read', () => {
  expect(render([])).toContain('No phones paired');
  expect(render([], { loading: true })).toContain('Loading phones');
  const failed = render([], { error: new Error('Read failed') });
  expect(failed).toMatch(/Read failed.*Retry/);
  expect(failed).not.toContain('No phones paired');
});
