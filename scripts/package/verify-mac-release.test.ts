import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const verify = fileURLToPath(new URL('./verify-mac-release.sh', import.meta.url));

it.skipIf(process.platform === 'win32')(
  'gates disk image stapling on the team, update feed and Apple result',
  () => {
    const cwd = mkdtempSync(join(tmpdir(), 'mac-sign-'));
    const out = join(cwd, 'apps/desktop/release');
    try {
      mkdirSync(out, { recursive: true });
      for (const name of ['test.zip', 'test.dmg']) writeFileSync(join(out, name), '');
      const mock = (cmd: string, body: string) =>
        writeFileSync(join(cwd, cmd), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
      mock('ditto', 'mkdir "$4/test.app"');
      mock('spctl', 'exit 0');
      mock('codesign', 'echo "Authority=Developer ID Application: Example"; echo "TeamIdentifier=TEAM"');
      mock(
        'xcrun',
        `echo "$1 $2" >> calls
if [[ $1 == notarytool ]]; then echo "{\\"status\\":\\"$RESULT\\"}"; fi`,
      );
      const run = (result: string, team = 'TEAM', feed = 'test.zip') => {
        writeFileSync(join(out, 'calls'), '');
        writeFileSync(join(out, 'latest-mac.yml'), feed);
        const child = spawnSync('bash', [verify], {
          cwd,
          encoding: 'utf8',
          env: {
            PATH: `${cwd}:${process.env.PATH}`,
            APPLE_TEAM_ID: team,
            APPLE_ID: 'test',
            APPLE_APP_SPECIFIC_PASSWORD: 'mock',
            RESULT: result,
          },
        });
        return { status: child.status, calls: readFileSync(join(out, 'calls'), 'utf8').trim().split('\n') };
      };
      expect(run('Accepted')).toEqual({
        status: 0,
        calls: ['stapler validate', 'notarytool submit', 'stapler staple', 'stapler validate'],
      });
      expect(run('Invalid')).toEqual({ status: 1, calls: ['stapler validate', 'notarytool submit'] });
      expect(run('Accepted', 'OTHER')).toEqual({ status: 1, calls: [''] });
      expect(run('Accepted', 'TEAM', 'test.zip\ntest.dmg')).toEqual({ status: 1, calls: [''] });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);
