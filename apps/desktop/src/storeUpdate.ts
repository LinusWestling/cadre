import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { UpdateEvent } from '@aieditor/shared';

type Command = 'check' | 'install';
type Run = (command: Command, signal: AbortSignal) => Promise<string>;

/** Only the AppX includes this helper. The renderer never supplies a path or HWND. */
export function storeCommands(windowHandle: () => Buffer | undefined): Run {
  return async (command, signal) => {
    const handle = windowHandle();
    if (!handle) throw new Error('No window for Microsoft Store');
    const hwnd = handle.readBigUInt64LE().toString();
    const helper = path.join(process.resourcesPath, 'store', 'StoreUpdate.exe');
    const result = await promisify(execFile)(helper, [command, hwnd], {
      windowsHide: true,
      timeout: command === 'check' ? 60_000 : 30 * 60_000,
      signal,
    });
    return result.stdout.trim();
  };
}

/** The Store controls availability, consent and restart. Never stage a GitHub installer or
 * stop the daemon before Windows has asked the user for permission. */
export function storeUpdate(emit: (event: UpdateEvent) => void, run: Run) {
  const lifetime = new AbortController();
  let pending: Promise<void> | undefined;
  let offered = false;

  function perform(command: Command): Promise<void> {
    if (pending) return pending;
    const install = command === 'install';
    if (lifetime.signal.aborted || (install && !offered)) return Promise.resolve();
    emit(install ? { state: 'store', installing: true } : { state: 'checking' });
    pending = run(command, lifetime.signal)
      .then((result) => {
        if (lifetime.signal.aborted) return;
        if (result === 'none' || (install && result === 'completed')) {
          offered = false;
          emit({ state: 'none' });
        } else if (result === (install ? 'canceled' : 'available')) {
          offered = true;
          emit({ state: 'store' });
        } else throw new Error('Unexpected Store response');
      })
      .catch(() => {
        if (lifetime.signal.aborted) return;
        if (offered) {
          emit({
            state: 'store',
            installError: install ? 'Try again or update from Microsoft Store.' : undefined,
          });
        } else {
          emit({ state: 'error', error: 'Could not check Microsoft Store. Try again or open its Library.' });
        }
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  }

  return {
    check: () => perform('check'),
    install: () => perform('install'),
    stop: () => lifetime.abort(),
  };
}
