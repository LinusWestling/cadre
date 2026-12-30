import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { type ConnectVaultReply, type ConnectVaultRequest, envVar } from '@aieditor/shared';
import { betaAccount, betaCredentials, betaSecret, redeemBeta } from './betaAccount.ts';
import { isPackaged } from './core/config.ts';
import { readJson, writeJson } from './core/jsonFile.ts';
import type { DesktopBetaHost } from './modules/remote/index.ts';

interface Port {
  postMessage(message: ConnectVaultRequest): void;
  on(event: 'message', receive: (event: { data: unknown }) => void): void;
}

type Simulation = Pick<DesktopBetaHost, 'desktop'> & Required<Pick<DesktopBetaHost, 'open'>>;
let simulation: Simulation | undefined;

/** A trusted local harness may install its simulated session before importing main. */
export function installLocalBeta(host: Simulation) {
  if (simulation || typeof host.open !== 'function') throw Error('Invalid local Connect host');
  simulation = host;
}

export function desktopBeta(port: Port, dataDir: string, host = simulation): DesktopBetaHost | undefined {
  if (!host) return;
  return { ...host, vault: connectVault(port, dataDir)('connect-beta.json') };
}

/** Only the unpackaged Electron utility process may opt in. Simulation uses its own injected host. */
export async function bootDesktopBeta(
  port: Port | undefined,
  dataDir: string,
  request: typeof fetch,
  env = process.env,
): Promise<DesktopBetaHost | undefined> {
  if (!port || isPackaged(env)) return;
  if (simulation) return desktopBeta(port, dataDir);
  if (env[envVar('CONNECT_PRIVATE_BETA')] !== '1') return;

  const vault = connectVault(port, dataDir);
  const accountStore = vault('connect-beta-account.json');
  let credentials: Awaited<ReturnType<typeof redeemBeta>> | undefined;
  try {
    const saved = await accountStore.read();
    if (saved !== null) {
      const parsed = betaCredentials.safeParse(JSON.parse(saved));
      if (!parsed.success) return;
      credentials = parsed.data;
    }
  } catch {
    return;
  }
  try {
    const code = await takeInvite(dataDir, accountStore.check);
    if (code) {
      const redeemed = await redeemBeta(code, request);
      await accountStore.write(JSON.stringify(redeemed));
      credentials = redeemed;
    }
  } catch {
    // Keep an existing session on a failed replacement. The consumed code is never replayed.
  }
  if (credentials) return { desktop: betaAccount(credentials, request), vault: vault('connect-beta.json') };
}

/** The owner supplies a private one-use file. Never follow links or read an unbounded file. */
async function takeInvite(dataDir: string, checkVault: () => Promise<string>) {
  const uid = process.getuid?.();
  if (uid === undefined) return; // Windows modes do not establish which principals can read the file.
  const inbox = path.join(dataDir, 'connect-beta-inbox');
  const file = path.join(inbox, 'desktop-invite');
  const [parent, dir] = await Promise.all([lstat(dataDir), lstat(inbox)]);
  if (!parent.isDirectory() || parent.uid !== uid || parent.mode & 0o022) return;
  if (!dir.isDirectory() || dir.uid !== uid || dir.mode & 0o077) return;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const entry = await handle.stat();
    if (!entry.isFile() || entry.uid !== uid || entry.mode & 0o077 || entry.nlink !== 1) return;
    const buffer = Buffer.alloc(46);
    const { bytesRead } = await handle.read(buffer);
    const code = buffer.toString('utf8', 0, bytesRead).replace(/\r?\n$/, '');
    if (!betaSecret.safeParse(code).success) return;
    await checkVault();
    const current = await lstat(file);
    if (current.dev !== entry.dev || current.ino !== entry.ino) return;
    await unlink(file);
    return code;
  } finally {
    await handle.close();
  }
}

function connectVault(port: Port, dataDir: string) {
  let pending: { id: string; finish: (value: string | null) => void } | undefined;
  port.on('message', ({ data }) => {
    const reply = data as ConnectVaultReply;
    if (reply?.type === 'connect.vault.reply' && reply.id === pending?.id) pending?.finish(reply.value);
  });
  const request = (operation: ConnectVaultRequest['operation'], value: string) =>
    new Promise<string>((resolve, reject) => {
      if (pending) return reject(Error('Keystore busy'));
      const id = randomUUID();
      const timer = setTimeout(() => pending?.finish(null), 2000);
      pending = {
        id,
        finish(result) {
          clearTimeout(timer);
          pending = undefined;
          if (!result) return reject(Error('Keystore unavailable'));
          resolve(result);
        },
      };
      try {
        port.postMessage({ type: 'connect.vault', id, operation, value });
      } catch {
        pending?.finish(null);
      }
    });
  return (name: string) => {
    const file = path.join(dataDir, name);
    return {
      check: () => request('seal', 'vault-check'),
      async read() {
        const data = await readJson<string | null>(file, null);
        return data === null ? null : request('open', data);
      },
      async write(value: string | null) {
        await writeJson(file, value === null ? null : await request('seal', value));
      },
    };
  };
}
