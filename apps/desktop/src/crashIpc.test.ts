import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = vi.hoisted(() => new Map<string, (event: unknown, ...args: unknown[]) => unknown>());
vi.mock('electron', () => {
  const add = (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
    handlers.set(channel, handler);
  return { ipcMain: { on: add, handle: add } };
});

const { registerCrashIpc } = await import('./crashIpc.ts');

const origin = 'http://127.0.0.1:34012';
const page = {};
const own = { sender: page, senderFrame: { parent: null, url: `${origin}/` } };
const call = (channel: string, event: object, ...args: unknown[]) => {
  const e = { ...event, returnValue: undefined as unknown };
  const result = handlers.get(channel)?.(e, ...args);
  return { result, returnValue: e.returnValue };
};

describe('crash report messages from the window', () => {
  const reports = {
    choice: vi.fn((): boolean | null | undefined => null),
    generation: vi.fn(() => 0),
    saveChoice: vi.fn(async () => {}),
    capture: vi.fn(),
  };
  beforeEach(() => {
    vi.clearAllMocks();
    registerCrashIpc({
      reports: reports as never,
      window: () => page as never,
      origin: () => origin,
      files: () => new Map(),
    });
  });

  it('answers the app page and remembers a dismissed question', async () => {
    expect(call('desktop:crash-state', own).returnValue).toEqual({
      choice: null,
      generation: 0,
      dismissed: false,
    });
    call('desktop:crash-dismiss', own);
    expect(call('desktop:crash-state', own).returnValue).toMatchObject({ dismissed: true });
    await call('desktop:crash-save', own, true).result;
    expect(reports.saveChoice).toHaveBeenCalledWith(true);
    await expect(call('desktop:crash-save', own, 'yes').result).rejects.toThrow();
    expect(reports.saveChoice).toHaveBeenCalledTimes(1);
    call('desktop:crash-error', own, 1, {});
    expect(reports.capture).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['another window', { ...own, sender: {} }],
    ['a frame inside the page', { sender: page, senderFrame: { parent: {}, url: `${origin}/` } }],
    ['another site', { sender: page, senderFrame: { parent: null, url: 'https://example.test/' } }],
    ['a frame that is gone', { sender: page, senderFrame: null }],
  ])('ignores %s', async (_who, event) => {
    expect(call('desktop:crash-state', event).returnValue).toBeNull();
    call('desktop:crash-dismiss', event);
    await expect(call('desktop:crash-save', event, true).result).rejects.toThrow();
    call('desktop:crash-error', event, 1, {});
    expect(reports.saveChoice).not.toHaveBeenCalled();
    expect(reports.capture).not.toHaveBeenCalled();
    expect(call('desktop:crash-state', own).returnValue).toMatchObject({ dismissed: false });
  });
});
