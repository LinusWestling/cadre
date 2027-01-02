/**
 * A whole daemon in a process of its own, so a test can kill it in the middle of a sign-in. Arguments: folder, service, key
 * of the protected storage, and optionally where saving stops (`written` or `renamed`), which it then tells the test.
 */
import { startDaemon } from '../../src/daemon.ts';
import { accountDisk } from './accountDisk.ts';
import { fakeVault, gate } from './accountVault.ts';

const [dataDir, origin, key, stop] = process.argv.slice(2) as [
  string,
  string,
  string,
  ('written' | 'renamed')?,
];
const daemon = await startDaemon(
  {
    host: '127.0.0.1',
    port: 0,
    desktopToken: 'test-desktop-token',
    dataDir,
    uiDir: null,
    dev: false,
    allowedOrigins: [],
    version: '0.0.0-test',
    quiet: false,
  },
  { keepAwake: () => {}, account: { vault: fakeVault(Buffer.from(key, 'hex')), origin } },
);
process.on('message', () => {
  if (!stop) return;
  const here = gate();
  accountDisk()[stop] = here;
  void here.reached.then(() => process.send!({ stopped: stop }));
  process.send!({ armed: stop });
});
process.send!({ url: daemon.url });
