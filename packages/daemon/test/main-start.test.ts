import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { envVar } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { daemonLogFile } from '../src/core/log.ts';
import { tempDir } from './support/tmp.ts';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));

it('a daemon that cannot start exits with a failure code and logs why', async () => {
  const dataDir = await tempDir();
  // Not readable as a settings file: loading it fails before the server listens.
  mkdirSync(path.join(dataDir, 'settings.json'));
  const child = spawn(process.execPath, ['--conditions=development', MAIN], {
    env: { ...process.env, [envVar('DATA_DIR')]: dataDir, [envVar('PORT')]: '0' },
    stdio: 'ignore',
  });
  const [code] = await once(child, 'exit');
  expect(code).toBe(1);
  expect(readFileSync(daemonLogFile(dataDir), 'utf8')).toContain('the daemon could not start');
});
