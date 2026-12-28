import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';
import { tempDir } from '../packages/daemon/test/support/tmp.ts';
import { seed, writeScenarioFiles } from './qa-seed.mjs';

it('keeps the mock scenario files identical to the full QA checkout without copying Git state', async () => {
  const full = await seed(await tempDir('qa-seed-'));
  const dir = await tempDir('qa-files-');
  writeScenarioFiles(dir);
  expect(existsSync(join(dir, '.git'))).toBe(false);
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const path = join(file.parentPath, file.name);
    expect(readFileSync(path, 'utf8'), path).toBe(readFileSync(join(full.repo, relative(dir, path)), 'utf8'));
  }
}, 60_000);
