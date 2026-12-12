import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { type DevServerConfig, LEGACY_REPO_CONFIG_DIRS, REPO_CONFIG_DIR } from '@aieditor/shared';
import { z } from 'zod';
import { fail } from '../../core/errors.ts';
import { writeJson } from '../../core/jsonFile.ts';
import { resolveInside } from '../../core/paths.ts';

const entry = z
  .object({
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(100),
    command: z.string().min(1).max(2000),
    cwd: z.string().max(4096).optional(),
    port: z.number().int().min(1).max(65535),
    env: z.record(z.string(), z.string()).optional(),
  })
  .strip();
const file = z.union([z.object({ version: z.literal(1), configs: z.array(entry) }), z.array(entry)]);

export const runJsonPath = (repoRoot: string): string => path.join(repoRoot, REPO_CONFIG_DIR, 'run.json');

/** Read `.<APP_NAME>/run.json`. A missing file is an empty list; a malformed one is a bad_request with the reason. */
export async function readRunConfigs(repoRoot: string): Promise<DevServerConfig[]> {
  // A repo set up under an earlier app name (D41) keeps its configs until the next save moves them.
  let text: string | null = null;
  for (const dir of [REPO_CONFIG_DIR, ...LEGACY_REPO_CONFIG_DIRS]) {
    try {
      text = await readFile(path.join(repoRoot, dir, 'run.json'), 'utf8');
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  if (text === null) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail('bad_request', `${REPO_CONFIG_DIR}/run.json is not valid JSON`);
  }
  const parsed = file.safeParse(raw);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return fail(
      'bad_request',
      `${REPO_CONFIG_DIR}/run.json: ${i?.path.join('.') ?? ''} ${i?.message ?? 'invalid'}`,
    );
  }
  return Array.isArray(parsed.data) ? parsed.data : parsed.data.configs;
}

export async function writeRunConfigs(
  repoRoot: string,
  configs: DevServerConfig[],
): Promise<DevServerConfig[]> {
  const ids = new Set<string>();
  for (const c of configs) {
    if (ids.has(c.id)) fail('bad_request', `duplicate config id "${c.id}"`);
    ids.add(c.id);
    if (c.cwd) await resolveInside(repoRoot, c.cwd);
  }
  await mkdir(path.dirname(runJsonPath(repoRoot)), { recursive: true });
  await writeJson(runJsonPath(repoRoot), { version: 1, configs });
  return configs;
}
