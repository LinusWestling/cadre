import { DEFAULT_PUSH_RELAY_URL, type RemoteStatus } from '@aieditor/shared';
import { createElement, type EffectCallback, type InputHTMLAttributes, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { PairPanel } from './PairPanel.tsx';
import { RemoteSettings } from './RemoteSettings.tsx';
import { RemoteSetup } from './RemoteSetup.tsx';

const app = vi.hoisted(() => ({
  api: { call: vi.fn() },
  status: {
    provider: 'cloudflare',
    state: 'error',
    error: 'DNS failed',
    step: 'dns',
    connectedDevices: 0,
  } as RemoteStatus,
  action: vi.fn((fn: (...args: unknown[]) => unknown) => [fn, app.busy]),
  save: vi.fn(),
  slots: [] as unknown[],
  index: 0,
  effects: [] as EffectCallback[],
  waiting: false,
  toggle: undefined as (() => void) | undefined,
  busy: false,
  input: undefined as InputHTMLAttributes<HTMLInputElement> | undefined,
  reset: undefined as { onClick: () => void } | undefined,
  remote: { pushRelayUrl: '', hostname: 'code.example.com', accessEmail: '' },
}));
// Keep field and disclosure state between static renders.
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffect: (effect: EffectCallback) => app.effects.push(effect),
  useState: (initial: unknown) => {
    const index = app.index++;
    if (!(index in app.slots)) app.slots[index] = initial;
    return [app.slots[index], (value: unknown) => (app.slots[index] = value)];
  },
}));
vi.mock('../../state/app.tsx', () => ({ useApp: () => app }));
vi.mock('../../domains/settings/data.ts', () => ({
  useSettings: () => ({ settings: { remote: app.remote }, save: app.save }),
}));
vi.mock('../../domains/account/data.ts', () => ({ useSubscription: () => ({ sub: null }) }));
vi.mock('../../domains/remote/data.ts', () => ({
  useRemoteStatus: () => app.status,
  useProviders: () => ({ info: { cloudflare: { installed: true, ready: true } } }),
  usePendingPairings: () =>
    app.waiting ? [{ pairingId: 'id', deviceName: 'Phone', words: ['one', 'two', 'three'] }] : [],
  useDevices: () => ({ list: [] }),
  useConnect: () => ({ data: null }),
}));
vi.mock('../../api/hooks.ts', () => ({ useEvent: vi.fn() }));
vi.mock('../../design/hooks/useNow.ts', () => ({ useNow: Date.now }));
vi.mock('../../api/action.ts', () => ({ useAction: app.action }));

vi.mock('../../design/layout.tsx', async (original) => {
  const kit = await original<typeof import('../../design/layout.tsx')>();
  return {
    ...kit,
    Disclosure: (props: Parameters<typeof kit.Disclosure>[0]) => {
      if (props.label === 'Advanced') app.toggle = props.onToggle;
      return kit.Disclosure(props);
    },
    SettingsRow: (props: Parameters<typeof kit.SettingsRow>[0]) => {
      if (props.label === 'Push relay') {
        const [field, reset] = props.children as ReactElement[];
        app.input = field?.props as typeof app.input;
        app.reset = reset?.props as typeof app.reset;
      }
      return kit.SettingsRow(props);
    },
  };
});
beforeEach(() => {
  app.remote.pushRelayUrl = DEFAULT_PUSH_RELAY_URL;
  app.index = 0;
  app.effects = [];
  app.waiting = false;
  app.slots = [];
  app.busy = false;
  app.save.mockReset();
  app.action.mockClear();
  app.api.call.mockClear();
  app.status.state = 'error';
});

it('keeps a failed provider switched on and disables it without opening setup', async () => {
  const setup = vi.fn();
  const html = renderToStaticMarkup(createElement(RemoteSettings, { onPair: vi.fn(), onSetup: setup }));
  expect(html).toMatch(/aria-checked="true" aria-label="Remote access"/);
  expect(html).toMatch(/DNS failed.*Set up/);
  await app.action.mock.calls[0]?.[0]();
  expect(app.api.call).toHaveBeenCalledWith('remote.disable', {});
  expect(setup).not.toHaveBeenCalled();
});

const cloudflare = () =>
  renderToStaticMarkup(createElement(RemoteSetup, { provider: 'cloudflare', onBack: vi.fn() }));

it.each(['on', 'starting'] as const)('locks both Cloudflare fields while %s', (state) => {
  app.status.state = state;
  expect(cloudflare().match(/<input[^>]*disabled/g)).toHaveLength(2);
});

it('lets the user clear the email on retry and explains who sets access', async () => {
  const html = cloudflare();
  expect(html).not.toMatch(/<input[^>]*disabled/);
  expect(html).toContain('Set access in Cloudflare');
  expect(html).toMatch(/aria-label="Failed"><span[^>]*><\/span><\/span><span>DNS record/);
  await app.action.mock.calls[0]?.[0]();
  expect(app.api.call).toHaveBeenCalledWith('remote.enable', {
    provider: 'cloudflare',
    hostname: 'code.example.com',
    accessEmail: null,
  });
});

it('keeps Push relay folded, saves a trimmed edit on blur and resets only a custom address', async () => {
  const view = () => {
    app.index = 0;
    return renderToStaticMarkup(createElement(RemoteSettings, { onPair: vi.fn(), onSetup: vi.fn() }));
  };
  expect(view()).toContain('Advanced');
  expect(view()).not.toContain('Push relay');
  app.toggle?.();
  const html = view();
  expect(html).toContain('aria-label="Push relay"');
  expect(html).toContain(DEFAULT_PUSH_RELAY_URL);
  expect(html).not.toContain('>Reset<');
  expect(html).toContain('on each phone');
  const blur = vi.fn();
  app.input?.onKeyDown?.({ key: 'Enter', currentTarget: { blur } } as never);
  expect(blur).toHaveBeenCalledOnce();
  const field = { value: 'http://invalid.example' };
  app.save.mockRejectedValueOnce(new Error('must be an HTTPS origin'));
  app.input?.onBlur?.({ currentTarget: field } as never);
  await Promise.resolve();
  expect(field.value).toBe(DEFAULT_PUSH_RELAY_URL);
  expect(view()).toContain('must be an HTTPS origin');
  const pushRelayUrl = 'https://push.example.com';
  await app.input?.onBlur?.({ currentTarget: { value: ` ${pushRelayUrl} ` } } as never);
  expect(app.save).toHaveBeenCalledWith({ remote: { pushRelayUrl } });
  app.remote.pushRelayUrl = pushRelayUrl;
  app.busy = true;
  const saving = view();
  expect(saving).toMatch(/<input[^>]*disabled/);
  expect(saving).toMatch(/<button[^>]*disabled[^>]*>Reset/);
  app.busy = false;
  expect(view()).toContain('>Reset<');
  await app.reset?.onClick();
  expect(app.save).toHaveBeenLastCalledWith({ remote: { pushRelayUrl: DEFAULT_PUSH_RELAY_URL } });
});

it('never shows a consumed direct code or replaces a new panel’s code after a late rejection', async () => {
  app.waiting = true;
  const render = () => {
    app.index = 0;
    return renderToStaticMarkup(
      createElement(PairPanel, { route: 'direct', onBack: vi.fn(), onDone: vi.fn() }),
    );
  };
  expect(render()).toContain('pair-words');
  app.api.call.mockResolvedValue({
    typed: { address: 'https://example.com', code: '12345678' },
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  const [start, consume] = app.effects;
  const close = start?.();
  await Promise.resolve();
  consume?.();
  const rejected = app.action.mock.calls[0]?.[0](false);
  app.waiting = false;
  app.busy = true;
  expect(render()).toContain('Confirming…');
  app.busy = false;
  expect(render()).toContain('New code');
  if (close) close();
  await rejected;
  expect(app.api.call.mock.calls.map(([method]) => method)).toEqual([
    'pairing.start',
    'pairing.confirm',
    'pairing.cancel',
  ]);
});
