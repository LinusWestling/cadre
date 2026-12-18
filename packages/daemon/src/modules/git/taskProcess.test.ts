import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { eventually } from '../../../test/support/eventually.ts';
import { tempDir } from '../../../test/support/tmp.ts';
import { taskProcess } from './taskProcess.ts';

it.skipIf(process.platform === 'win32')('stops background children when npm exits successfully', async () => {
  const cwd = await tempDir();
  await writeFile(
    path.join(cwd, 'package.json'),
    JSON.stringify({ scripts: { test: 'sleep 30 >/dev/null 2>&1 & echo $!' } }),
  );
  const result = await taskProcess(
    cwd,
    'npm',
    ['--silent', '--ignore-scripts', 'run', 'test'],
    new AbortController().signal,
  );
  expect(result.code).toBe(0);
  const pid = Number(result.stdout.trim());
  expect(pid).toBeGreaterThan(1);
  try {
    await eventually(
      () => {
        try {
          process.kill(pid, 0);
          return false;
        } catch (e) {
          return (e as NodeJS.ErrnoException).code === 'ESRCH';
        }
      },
      { timeoutMs: 2000, what: 'background child to exit' },
    );
  } finally {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
});
