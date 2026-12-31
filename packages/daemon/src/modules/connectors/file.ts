import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { Connector, ParsedParams } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import { upgradeStored } from './legacy.ts';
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

const serialize = (connectors: StoredConnector[]) => ({ version: 1, connectors });

export function connectorFile(
  dataDir: string,
  onCommit?: (list: Connector[]) => void,
  warn: (message: string) => void = console.warn,
) {
  const file = path.join(dataDir, 'connectors.json');
  const lock = `${file}.lock`;
  // A raw digest would let clients check guesses about the stored values offline.
  const key = randomBytes(32);
  const revisionOf = ({ generation, ...c }: StoredConnector) =>
    createHmac('sha256', key)
      .update(JSON.stringify({ generation, ...c }))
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
  async function read(strict = true): Promise<StoredConnector[]> {
    const saved = await readJson<unknown>(file, undefined).catch(() =>
      fail('internal', 'Cannot read connectors.json. Check the file and its permissions.'),
    );
    if (saved === undefined) return [];
    const raw = upgradeStored(saved);
    const list = normalizeStored(raw);
    if (strict && !isDeepStrictEqual(raw, serialize(list)))
      fail('conflict', 'Unexpected connectors.json format. Check the file before editing.');
    return list;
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
  function change(fn: (list: StoredConnector[]) => StoredConnector[]) {
    const run = () =>
      withLock(async () => {
        const next = fn(await read());
        await writeJson(file, serialize(next));
        // Publish before unlocking so a newer CLI edit cannot be overtaken by this event.
        const result = publicList(next);
        onCommit?.(result);
        return result;
      });
    const result = queue.then(run);
    queue = result.catch(() => undefined);
    return result;
  }

  return {
    read,
    publicList,
    save: ({ connector, replaces, revision, reviewedEndpoints }: ParsedParams<'connectors.save'>) =>
      change((l) => {
        if (replaces) reviewed(l, replaces, revision);
        return saveInto(l, connector, replaces, reviewedEndpoints).map((c) =>
          c.name === connector.name ? { ...c, generation: randomUUID() } : c,
        );
      }),
    async testDraft({ connector, replaces, revision, reviewedEndpoints }: ParsedParams<'connectors.test'>) {
      if (!connector) return;
      const draft = (list: StoredConnector[]) =>
        saveInto(list, connector, replaces, reviewedEndpoints).find((c) => c.name === connector.name);
      if (!replaces) return draft(await read(false));
      // Capture the validated command and retained values together. The probe itself runs outside the lock.
      return withLock(async () => {
        const connectors = await read();
        reviewed(connectors, replaces, revision);
        return draft(connectors);
      });
    },
    setEnabled: ({ name, enabled, revision }: { name: string; enabled: boolean; revision?: string }) =>
      change((l) => {
        reviewed(l, name, revision).enabled = enabled;
        return l;
      }),
    remove: ({ name, revision }: { name: string; revision?: string }) =>
      change((l) => {
        const c = reviewed(l, name, revision);
        return l.filter((x) => x !== c);
      }),
  };
}
