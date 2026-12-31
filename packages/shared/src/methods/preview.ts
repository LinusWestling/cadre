/** File preview (D11, D16). */
import { z } from 'zod';
import type { PreviewItem } from '../domain/system.ts';
import { def } from './def.ts';
import { relPath, repoId, repoOnly } from './schemas.ts';

export const previewMethods = {
  'preview.list': def<PreviewItem[]>()(repoOnly.extend({ target: relPath.optional() }), 'desktop'),
  /** Short-lived, path-scoped URL for the desktop file viewer. */
  'preview.url': def<{ url: string; expiresAt: string }>()(
    z.object({ repoId, path: relPath }).strict(),
    'desktop',
  ),
  /**
   * Open an HTML file, with the files beside it, on the isolated preview origin. `url` is the frame to show.
   * `chatUrl` is the desktop's grant from `session.fileUrl`. `preview.missing` names what the page did not get.
   */
  'preview.page': def<{ id: string; url: string }>()(
    z.union([
      z.strictObject({ repoId, path: relPath }),
      z.strictObject({ chatUrl: z.string().min(1).max(16_384) }),
    ]),
    'desktop',
  ),
  /**
   * Where does a file named by a `preview:` link live? Absolute paths are looked up as given; relative ones are
   * tried in this repo, in repositories nested inside it, then in the other recent repos. `repoId` is set when the
   * folder is a known repository (otherwise the desktop app opens it from `abs`).
   */
  'preview.locate': def<{ abs: string; repoId: string | null } | null>()(
    z.object({ repoId, path: relPath }).strict(),
    'desktop',
  ),
} as const;
