import type { AgentBackendInfo, AppInfo } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { runInTerminal } from '../../state/terminalLink.ts';
import { ConnectButtons } from './AgentConnect.tsx';
import { useConnect } from './useConnect.ts';

let api: { role: AppInfo['role']; app: Pick<AppInfo, 'platform'> | null };
vi.mock('../../state/app.tsx', () => ({
  useApp: () => ({ api, repo: { path: '/project' }, toast: vi.fn() }),
}));
vi.mock('../../state/desktop.ts', () => ({ desktop: undefined }));
vi.mock('../../state/terminalLink.ts', () => ({ runInTerminal: vi.fn() }));
vi.mock('../usage/data.ts', () => ({ useUsage: () => ({ refresh: vi.fn() }) }));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  // Read the client snapshot during server rendering of the test component.
  useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
}));

const missing = {
  provider: 'mistral',
  backend: 'mistral-acp',
  installed: false,
  login: { status: 'unknown', method: null },
} as AgentBackendInfo;

function Controls({ info, onReady }: { info: AgentBackendInfo; onReady: (install: () => void) => void }) {
  const connect = useConnect(vi.fn());
  onReady(() => connect.install(info));
  return createElement(ConnectButtons, { info, connect, compact: true });
}

function renderInstallControls(info = missing) {
  let install: (() => void) | undefined;
  const html = renderToStaticMarkup(
    createElement(Controls, {
      info,
      onReady: (action) => {
        install = action;
      },
    }),
  );
  return { html, install: () => install?.() };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  [
    'win32',
    'uv tool install --python 3.14 mistral-vibe',
    ['uv', 'tool', 'install', '--python', '3.14', 'mistral-vibe'],
  ],
  [
    'linux',
    'curl -LsSf https://mistral.ai/vibe/install.sh | bash',
    ['sh', '-c', 'curl -LsSf https://mistral.ai/vibe/install.sh | bash'],
  ],
])('displays and runs the %s Vibe installer in a desktop browser', (platform, line, argv) => {
  api = { role: 'desktop', app: { platform } };
  const { html, install } = renderInstallControls();
  install();
  expect(html).toContain(`Runs ${line} in the terminal`);
  expect(runInTerminal).toHaveBeenCalledWith(
    argv,
    '/project',
    'Mistral Vibe install',
    'setup:mistral-acp:install',
    true,
  );
});

it('copies the daemon’s PowerShell installer when the window cannot run it', () => {
  api = { role: 'device', app: { platform: 'win32' } };
  const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
  vi.stubGlobal('navigator', { clipboard });
  const { html, install } = renderInstallControls({ ...missing, provider: 'muse', backend: 'muse-acp' });
  install();
  expect(html).toContain('Copy install command');
  expect(html).toContain('irm https://dev.meta.ai/install.ps1 | iex');
  expect(clipboard.writeText).toHaveBeenCalledWith('irm https://dev.meta.ai/install.ps1 | iex');
  expect(runInTerminal).not.toHaveBeenCalled();
});
