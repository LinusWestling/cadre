import { mkdir, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { Connector, InstalledPlugin, ParsedParams } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import {
  type Integrations,
  publicPlugins,
  readIntegrations,
  removePlugin,
  savePlugin,
  serialize,
} from './plugins.ts';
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
  onCommit?: (list: Connector[], plugins: InstalledPlugin[], serversChanged: boolean) => void,
  warn: (message: string) => void = console.warn,
) {
  const file = path.join(dataDir, 'connectors.json');
  const lock = `${file}.lock`;

  // Atomic renames let sessions read without locking. Only launches and daemon reads tolerate damaged entries.
  async function read(strict = true): Promise<Integrations> {
    const raw = await readJson<unknown>(file, undefined).catch(() =>
      fail('internal', 'Cannot read connectors.json. Check the file and its permissions.'),
    );
    if (raw === undefined) return { connectors: [], plugins: [] };
    const state = readIntegrations(normalizeStored(raw), raw);
    if (strict && !isDeepStrictEqual(raw, serialize(state)))
      fail('conflict', 'Unexpected connectors.json format. Check the file before editing.');
    return state;
  }

  let queue: Promise<unknown> = Promise.resolve();
  function change(fn: (state: Integrations) => Integrations) {
    const run = async () => {
      await mkdir(dataDir, { recursive: true, mode: 0o700 });
      await acquire(lock);
      try {
        const before = await read();
        const next = fn(before);
        await writeJson(file, serialize(next));
        // Publish before unlocking so a newer CLI edit cannot be overtaken by this event.
        const result = next.connectors.map(toPublic);
        onCommit?.(result, publicPlugins(next), !isDeepStrictEqual(before.connectors, next.connectors));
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

  const manual = (fn: (list: StoredConnector[]) => StoredConnector[]) =>
    change((state) => ({
      ...state,
      // Preserve the same manual-then-bundled order the next read will see.
      connectors: fn(state.connectors).sort((a, b) => Number(!!a.plugin) - Number(!!b.plugin)),
    }));
  return {
    read,
    load: async (strict = true) => (await read(strict)).connectors,
    savePlugin: (setup: ParsedParams<'plugins.save'>) => change((state) => savePlugin(state, setup)),
    removePlugin: (params: ParsedParams<'plugins.remove'>) => change((state) => removePlugin(state, params)),
    save: ({ connector, replaces, reviewedEndpoints }: ParsedParams<'connectors.save'>) =>
      manual((l) => saveInto(l, connector, replaces, reviewedEndpoints)),
    setEnabled: ({ name, enabled }: ParsedParams<'connectors.setEnabled'>) =>
      manual((l) => {
        const c = existing(l, name);
        if (c.plugin) fail('conflict', 'Manage this server through its plugin.');
        return l.map((x) => (x === c ? { ...c, enabled } : x));
      }),
    remove: ({ name }: ParsedParams<'connectors.remove'>) =>
      manual((l) => {
        const c = existing(l, name);
        if (c.plugin) fail('conflict', 'Manage this server through its plugin.');
        return l.filter((x) => x !== c);
      }),
  };
}
