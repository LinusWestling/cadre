import { stat } from 'node:fs/promises';
import path from 'node:path';
import { json } from 'node:stream/consumers';
import { APP_NAME, CONNECTOR_NAME_RE, envVar, METHODS } from '@aieditor/shared';
import { fail, RpcFailure } from '../../core/errors.ts';
import { homeDir } from '../../core/paths.ts';
import { connectorFile } from './file.ts';
import { toPublic } from './store.ts';

const usage = `npm run --silent connectors -- list | add | replace NAME | enable NAME | disable NAME | remove NAME
Pipe one connector JSON object to add or replace. See README.md for examples.
Uses the desktop data folder unless ${envVar('DATA_DIR')} is set.`;

function desktopDir() {
  const home = homeDir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', APP_NAME);
  if (process.platform === 'win32')
    return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), APP_NAME);
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), APP_NAME);
}

async function main(args: string[]) {
  const [command, name = ''] = args;
  if (!command || command === '--help') return console.log(usage);
  if (command === 'list' || command === 'add') {
    if (args.length !== 1) return fail('bad_request', usage);
  } else if (
    args.length !== 2 ||
    !CONNECTOR_NAME_RE.test(name) ||
    !['replace', 'enable', 'disable', 'remove'].includes(command)
  ) {
    return fail('bad_request', usage);
  }

  const dir = process.env[envVar('DATA_DIR')] ?? desktopDir();
  if (!(await stat(dir).catch(() => null))?.isDirectory())
    return fail(
      'not_found',
      `Open ${APP_NAME} once or set ${envVar('DATA_DIR')} to an existing data folder.`,
    );
  const file = connectorFile(dir);
  switch (command) {
    case 'list': {
      // Even URLs and command arguments may contain credentials.
      const list = (await file.load())
        .map(toPublic)
        .map(({ name, enabled, transport, env, headers }) => ({ name, enabled, transport, env, headers }));
      return console.log(JSON.stringify(list, null, 2));
    }
    case 'add':
    case 'replace': {
      if (process.stdin.isTTY) return fail('bad_request', 'Pipe connector JSON on standard input.');
      const connector = await json(process.stdin).catch(() =>
        fail('bad_request', 'Invalid JSON on standard input.'),
      );
      const parsed = METHODS['connectors.save'].params.safeParse({
        connector,
      });
      if (!parsed.success) {
        const field = parsed.error.issues[0]?.path[1];
        return fail(
          'bad_request',
          field ? `Invalid connector field: ${String(field)}` : 'Invalid connector object.',
        );
      }
      await file.save({ ...parsed.data, ...(command === 'replace' ? { replaces: name } : {}) });
      break;
    }
    case 'enable':
    case 'disable':
      await file.setEnabled({ name, enabled: command === 'enable' });
      break;
    case 'remove':
      await file.remove({ name });
      break;
  }
  console.log('Connectors updated for new sessions.');
}

main(process.argv.slice(2)).catch((error) => {
  // Parser and filesystem errors may include fragments of the input.
  console.error(
    error instanceof RpcFailure
      ? error.message
      : 'Cannot update connectors.json. Check the data folder permissions.',
  );
  process.exitCode = 1;
});
