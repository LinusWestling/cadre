import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import type { Gate } from './accountVault.ts';

/** The disk below `account.json`, which a test can stop or break. Every other file is left alone. Ends with `restore`. */
export function accountDisk() {
  const { readFile, rename } = fs;
  const ours = (file: unknown) => path.basename(String(file)) === 'account.json';
  const broken = (code: string) => Object.assign(new Error(code), { code });
  const disk = {
    /** The new file is complete beside the old one. */
    written: undefined as Gate | undefined,
    /** The new file is in place, and nobody knows yet. */
    renamed: undefined as Gate | undefined,
    /** Before the file is read. */
    reading: undefined as Gate | undefined,
    /** An error code for each write, or for each read. */
    noWrites: undefined as string | undefined,
    noReads: undefined as string | undefined,
    /** How many more writes `noWrites` is for, and reads `noReads`. */
    brokenWrites: Number.POSITIVE_INFINITY,
    brokenReads: Number.POSITIVE_INFINITY,
    restore() {
      Object.assign(fs, { readFile, rename });
      syncBuiltinESMExports();
    },
  };
  Object.assign(fs, {
    async readFile(...args: Parameters<typeof readFile>) {
      if (!ours(args[0])) return readFile(...args);
      await disk.reading?.pass();
      if (disk.noReads && disk.brokenReads-- > 0) throw broken(disk.noReads);
      return readFile(...args);
    },
    async rename(from: string, to: string) {
      if (!ours(to)) return rename(from, to);
      await disk.written?.pass();
      if (disk.noWrites && disk.brokenWrites-- > 0) throw broken(disk.noWrites);
      await rename(from, to);
      await disk.renamed?.pass();
    },
  });
  syncBuiltinESMExports();
  return disk;
}
