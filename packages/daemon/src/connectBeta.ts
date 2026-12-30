import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ConnectVaultReply, ConnectVaultRequest } from '@aieditor/shared';
import { readJson, writeJson } from './core/jsonFile.ts';
import type { DesktopBetaHost } from './modules/remote/index.ts';

interface Port {
  postMessage(message: ConnectVaultRequest): void;
  on(event: 'message', receive: (event: { data: unknown }) => void): void;
}

type Simulation = Pick<DesktopBetaHost, 'desktop' | 'open'>;
let simulation: Simulation | undefined;

/** A trusted local harness may install its simulated session before importing main. */
export function installLocalBeta(host: Simulation) {
  if (simulation || typeof host.open !== 'function') throw Error('Invalid local Connect host');
  simulation = host;
}

export function desktopBeta(port: Port, dataDir: string, host = simulation): DesktopBetaHost | undefined {
  if (!host) return;
  const file = path.join(dataDir, 'connect-beta.json');
  let pending: { id: string; finish: (value: string | null) => void } | undefined;
  port.on('message', ({ data }) => {
    const reply = data as ConnectVaultReply;
    if (reply?.type === 'connect.vault.reply' && reply.id === pending?.id) pending?.finish(reply.value);
  });
  const request = (operation: ConnectVaultRequest['operation'], value: string) =>
    new Promise<string>((resolve, reject) => {
      if (pending) return reject(Error('Keystore busy'));
      const id = randomUUID();
      const timer = setTimeout(() => pending?.finish(null), 5000);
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
  return {
    ...host,
    vault: {
      async read() {
        const data = await readJson<string | null>(file, null);
        return data === null ? null : request('open', data);
      },
      async write(value) {
        await writeJson(file, value === null ? null : await request('seal', value));
      },
    },
  };
}
