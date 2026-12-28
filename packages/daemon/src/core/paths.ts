import { realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { envVar } from '@aieditor/shared';
import { fail } from './errors.ts';

/** Lexical containment for Git snapshot names only. Use resolveInside for any filesystem access. */
export function resolveRelative(root: string, rel: string): string {
  if (path.isAbsolute(rel) || rel.includes('\0'))
    fail('bad_request', 'path must be relative to the repository');
  const abs = path.resolve(root, rel);
  if (!isWithin(root, abs)) fail('forbidden', 'path escapes the repository');
  return abs;
}

/**
 * Resolve a client-supplied repo-relative path and confine it to `root`.
 * Rejects absolute paths, `..` escapes and symlinks that point outside the checkout.
 * Every module that touches files with a client path MUST go through this.
 */
export async function resolveInside(
  root: string,
  rel: string,
  mode: 'target' | 'entry' = 'target',
): Promise<string> {
  const abs = resolveRelative(root, rel);
  // Resolve symlinks of the deepest existing ancestor.
  // Git can inspect a directory entry (including a symlink) without opening its target.
  // Never opt into this for a content read or write.
  let probe = mode === 'entry' && abs !== path.resolve(root) ? path.dirname(abs) : abs;
  for (;;) {
    try {
      const real = await realpath(probe);
      const rootReal = await realpath(root);
      if (!isWithin(rootReal, real)) fail('forbidden', 'path escapes the repository');
      return abs;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // A historical Git path may now have a regular file as an ancestor.
      if (code !== 'ENOENT' && !(mode === 'entry' && code === 'ENOTDIR')) throw e;
      const up = path.dirname(probe);
      if (up === probe) return abs;
      probe = up;
    }
  }
}

export function isWithin(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Common exclusions for checkout discovery and preview walks. */
export const isSkippedDir = (name: string): boolean => name.startsWith('.') || name === 'node_modules';

/** The user's home. `<APP>_HOME_OVERRIDE` redirects it for tests and QA so nothing touches the real home. */
export function homeDir(env: NodeJS.ProcessEnv = process.env): string {
  return env[envVar('HOME_OVERRIDE')] || os.homedir();
}

/** Direct project ancestors only. Never infer the home directory or a volume root as a project. */
export function projectParents(root: string): string[] {
  const parents: string[] = [];
  let dir = root;
  for (let i = 0; i < 3; i++) {
    dir = path.dirname(dir);
    if (dir === path.dirname(dir) || isWithin(dir, homeDir())) break;
    parents.push(dir);
  }
  return parents;
}

/** Claude's config folder: `$CLAUDE_CONFIG_DIR`, else `<home>/.claude` (moves with the env var, research/skills.md). */
export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.CLAUDE_CONFIG_DIR;
  return fromEnv ? path.resolve(fromEnv) : path.join(homeDir(env), '.claude');
}
