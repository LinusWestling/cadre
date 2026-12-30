import { createHmac, randomBytes, randomUUID } from 'node:crypto';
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
  onCommit?: (list: Connector[], plugins: InstalledPlugin[]) => void,
  warn: (message: string) => void = console.warn,
) {
  const file = path.join(dataDir, 'connectors.json');
  const lock = `${file}.lock`;
  // A raw digest would let clients check guesses about the stored values offline.
  const key = randomBytes(32);
  const revisionOf = ({ generation, automation, ...c }: StoredConnector) =>
    createHmac('sha256', key)
      .update(JSON.stringify({ generation, automation, ...c }))
      .digest('hex');
  const publicList = (list: StoredConnector[]): Connector[] =>
    list.map((c) => ({ ...toPublic(c), revision: revisionOf(c) }));
  const reviewed = (list: StoredConnector[], name: string, revision: string | undefined) => {
    const c = existing(list, name);
    if (revision !== undefined && revision !== revisionOf(c))
      fail('conflict', 'This connector changed. Reopen it to review the current setup.');
    return c;
  };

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

  async function withLock<T>(fn: () => Promise<T>): Promise<T> {
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    await acquire(lock);
    try {
      return await fn();
    } finally {
      await rmdir(lock).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT')
          warn('Could not release connectors.json.lock. Check the lock before the next edit.');
      });
    }
  }

  let queue: Promise<unknown> = Promise.resolve();
  function change(fn: (state: Integrations) => Integrations) {
    const run = () =>
      withLock(async () => {
        const next = fn(await read());
        await writeJson(file, serialize(next));
        // Publish before unlocking so a newer CLI edit cannot be overtaken by this event.
        const result = publicList(next.connectors);
        onCommit?.(result, publicPlugins(next));
        return result;
      });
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
    publicList,
    load: async (strict = true) => (await read(strict)).connectors,
    savePlugin: (setup: ParsedParams<'plugins.save'>) => change((state) => savePlugin(state, setup)),
    removePlugin: (params: ParsedParams<'plugins.remove'>) => change((state) => removePlugin(state, params)),
    save: ({ connector, replaces, revision, reviewedEndpoints }: ParsedParams<'connectors.save'>) =>
      manual((l) => {
        if (replaces) reviewed(l, replaces, revision);
        return saveInto(l, connector, replaces, reviewedEndpoints).map((c) =>
          c.name === connector.name ? { ...c, generation: randomUUID() } : c,
        );
      }),
    async testDraft({ connector, replaces, revision, reviewedEndpoints }: ParsedParams<'connectors.test'>) {
      if (!connector) return;
      const draft = (list: StoredConnector[]) =>
        saveInto(list, connector, replaces, reviewedEndpoints).find((c) => c.name === connector.name);
      if (!replaces) return draft((await read(false)).connectors);
      // Capture the validated command and retained values together. The probe itself runs outside the lock.
      return withLock(async () => {
        const { connectors } = await read();
        reviewed(connectors, replaces, revision);
        return draft(connectors);
      });
    },
    setEnabled: ({
      name,
      enabled,
      automation,
      revision,
    }: {
      name: string;
      enabled: boolean;
      automation?: boolean;
      revision?: string;
    }) =>
      manual((l) => {
        const c = reviewed(l, name, revision);
        if (c.plugin) fail('conflict', 'Manage this server through its plugin.');
        if (automation) {
          if (enabled) c.automation = true;
          else delete c.automation;
        } else c.enabled = enabled;
        return l;
      }),
    remove: ({ name, revision }: { name: string; revision?: string }) =>
      manual((l) => {
        const c = reviewed(l, name, revision);
        if (c.plugin) fail('conflict', 'Manage this server through its plugin.');
        return l.filter((x) => x !== c);
      }),
  };
}
