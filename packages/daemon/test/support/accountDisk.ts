import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import type { Gate } from './accountVault.ts';

/** The disk below `account.json`, which a test can stop or break. Every other file is left alone. Ends with `restore`. */
export function accountDisk() {
  const { mkdir, readFile, rename, unlink, writeFile } = fs;
  const ours = (file: unknown) => path.basename(String(file)) === 'account.json';
  const broken = (code: string) => Object.assign(new Error(code), { code });
  /** What each step under way is about. */
  const busy: string[] = [];
  const disk = {
    /** The new file is complete beside the old one. */
    written: undefined as Gate | undefined,
    /** The new file is in place, and nobody knows yet. */
    renamed: undefined as Gate | undefined,
    /** Before the file is read. */
    reading: undefined as Gate | undefined,
    /** What is in the file was read, and nobody knows yet. */
    read: undefined as Gate | undefined,
    /** An error code for each write, or for each read. */
    noWrites: undefined as string | undefined,
    noReads: undefined as string | undefined,
    /** How many more writes `noWrites` is for, and reads `noReads`. */
    brokenWrites: Number.POSITIVE_INFINITY,
    brokenReads: Number.POSITIVE_INFINITY,
    /** Whether a step for the account in this folder is under way, held or not. Nothing else in the process counts. */
    busy: (folder: string) =>
      busy.some((at) => at === folder || at.startsWith(path.join(folder, 'account.json'))),
    restore() {
      Object.assign(fs, { mkdir, readFile, rename, unlink, writeFile });
      syncBuiltinESMExports();
    },
  };
  const steps = {
    ...{ mkdir, unlink, writeFile },
    async readFile(...args: Parameters<typeof readFile>) {
      if (!ours(args[0])) return readFile(...args);
      await disk.reading?.pass();
      if (disk.noReads && disk.brokenReads-- > 0) throw broken(disk.noReads);
      const text = await readFile(...args);
      await disk.read?.pass();
      return text;
    },
    async rename(from: string, to: string) {
      if (!ours(to)) return rename(from, to);
      await disk.written?.pass();
      if (disk.noWrites && disk.brokenWrites-- > 0) throw broken(disk.noWrites);
      await rename(from, to);
      await disk.renamed?.pass();
    },
  };
  for (const [name, step] of Object.entries(steps) as [string, (...args: unknown[]) => Promise<unknown>][])
    Object.assign(fs, {
      async [name](...args: unknown[]) {
        const at = String(args[0]);
        busy.push(at);
        try {
          return await step(...args);
        } finally {
          busy.splice(busy.indexOf(at), 1);
        }
      },
    });
  syncBuiltinESMExports();
  return disk;
}
