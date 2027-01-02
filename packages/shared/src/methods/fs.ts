/** Files (light editor: writing is desktop only, D6). */
import { z } from 'zod';
import type { FileContent, FileEntry } from '../domain/git.ts';
import { def } from './def.ts';
import { relPath, repoId } from './schemas.ts';

export const fsMethods = {
  'fs.list': def<FileEntry[]>()(z.object({ repoId, dir: z.string().max(4096) }).strict(), 'device'),
  'fs.read': def<FileContent>()(z.object({ repoId, path: relPath }).strict(), 'device'),
  'fs.write': def<FileContent>()(
    z
      .object({
        repoId,
        path: relPath,
        content: z.string().max(10_000_000),
        expectedMtimeMs: z.number().optional(),
        expectedVersion: z.string().min(1).max(256).nullable().optional(),
      })
      .strict(),
    'desktop',
  ),
} as const;
