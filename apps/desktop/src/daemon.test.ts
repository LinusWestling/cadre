import { EventEmitter } from 'node:events';
import { envVar, KEEP_ACCOUNT_ARG } from '@aieditor/shared';
import { afterEach, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  app: { isPackaged: false, getPath: () => '/made-up' },
  fork: vi.fn(),
}));
vi.mock('electron', () => ({
  app: electron.app,
  dialog: {},
  safeStorage: {},
  utilityProcess: { fork: electron.fork },
}));
vi.mock('node:module', () => ({ createRequire: () => ({ resolve: () => '/made-up/daemon.js' }) }));
vi.mock('./preview.ts', () => ({ attachPreview: vi.fn() }));
vi.mock('./window.ts', () => ({ currentWindow: vi.fn() }));

const { startDaemon } = await import('./daemon.ts');
const { resourcesPath } = process;
afterEach(() => {
  Object.assign(process, { resourcesPath });
  vi.unstubAllEnvs();
});

it.each([true, false])(
  'tells the daemon whether it may keep the account (installed: %s)',
  async (packaged) => {
    electron.app.isPackaged = packaged;
    Object.assign(process, { resourcesPath: '/made-up' });
    // What a person's shell can hold. It decides nothing here.
    vi.stubEnv(envVar('PACKAGED'), '1');
    const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
    electron.fork.mockReset().mockReturnValue(child);
    const ready = startDaemon({
      token: 'made-up',
      version: '1.2.3',
      keepAwake: { set: vi.fn(), close: vi.fn() } as never,
      openAtLogin: { set: vi.fn() } as never,
      daemonFiles: {} as never,
    });
    child.emit('message', { type: 'ready', port: 1234 });
    expect(await ready).toBe(1234);
    expect(electron.fork.mock.calls[0]![1]).toEqual(packaged ? [KEEP_ACCOUNT_ARG] : []);
  },
);
