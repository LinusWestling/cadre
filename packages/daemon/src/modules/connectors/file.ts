import { mkdir, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { Connector, ParsedParams } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import { normalizeStored, type StoredConnector, saveInto, toPublic } from './store.ts';

export const existing = (list: StoredConnector[], name: string): StoredConnector =>
  list.find((c) => c.name === name) ?? fail('not_found', `No connector named ${name}`);

/** The desktop and the local CLI share this read-modify-write lock. Never steal a slow writer's lock. */
async function acquire(lock: string) {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      await mkdir(lock, { mode: 0o700 });
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      await delay(50);
    }
  }
  fail('conflict', 'connectors.json is busy. Try again or check for a leftover connectors.json.lock.');
}

export function connectorFile(
  dataDir: string,
  onCommit?: (list: Connector[]) => void,
  warn: (message: string) => void = console.warn,
) {
  const file = path.join(dataDir, 'connectors.json');
  const lock = `${file}.lock`;

  // Atomic renames let sessions read without locking. Only launches and daemon reads tolerate damaged entries.
  async function load(strict = true) {
    const raw = await readJson<unknown>(file, undefined).catch(() =>
      fail('internal', 'Cannot read connectors.json. Check the file and its permissions.'),
    );
    if (raw === undefined) return [];
    const connectors = normalizeStored(raw);
    if (strict && !isDeepStrictEqual(raw, { version: 1, connectors }))
      fail('conflict', 'Unexpected connectors.json format. Check the file before editing.');
    return connectors;
  }

  let queue: Promise<unknown> = Promise.resolve();
  function change(fn: (list: StoredConnector[]) => StoredConnector[]) {
    const run = async () => {
      await mkdir(dataDir, { recursive: true, mode: 0o700 });
      await acquire(lock);
      try {
        const next = fn(await load());
        await writeJson(file, { version: 1, connectors: next });
        // Publish before unlocking so a newer CLI edit cannot be overtaken by this event.
        const result = next.map(toPublic);
        onCommit?.(result);
        return result;
      } finally {
        await rmdir(lock).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT')
            warn('Could not release connectors.json.lock. Check the lock before the next edit.');
        });
      }
    };
    const result = queue.then(run);
    queue = result.catch(() => undefined);
    return result;
  }

  return {
    load,
    save: ({ connector, replaces }: ParsedParams<'connectors.save'>) =>
      change((l) => saveInto(l, connector, replaces)),
    setEnabled: ({ name, enabled, automation }: ParsedParams<'connectors.setEnabled'>) =>
      change((l) => {
        const c = existing(l, name);
        if (!automation) return l.map((x) => (x === c ? { ...c, enabled } : x));
        if (enabled) c.automation = true;
        else delete c.automation;
        return l;
      }),
    remove: ({ name }: ParsedParams<'connectors.remove'>) =>
      change((l) => {
        const c = existing(l, name);
        return l.filter((x) => x !== c);
      }),
  };
}
