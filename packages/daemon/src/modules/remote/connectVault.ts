import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ConnectVaultReply, ConnectVaultRequest } from '@aieditor/shared';
import { readJson, writeJson } from '../../core/jsonFile.ts';

export interface ConnectVault {
  /** Rejects when this computer has no protected storage, or it is locked. */
  check(): Promise<void>;
  read(): Promise<string | null>;
  write(value: string | null): Promise<void>;
}

/** Electron's private port to the daemon. */
export interface SealerPort {
  postMessage(message: ConnectVaultRequest): void;
  on(event: 'message', receive: (event: { data: unknown }) => void): void;
}

const FILE = 'connect.json';
/** The first use can wait for the user to allow the keychain. */
const REPLY_MS = 60_000;

/** Electron's safeStorage behind the private port. Both reject when it is missing, locked or refuses the value. */
export interface Sealer {
  seal(value: string): Promise<string>;
  open(sealed: string): Promise<string>;
}

/** One kind of record. What was sealed as another kind does not open. */
export function sealer(port: SealerPort, record?: ConnectVaultRequest['record']): Sealer {
  const pending = new Map<string, (value: string | null) => void>();
  port.on('message', ({ data }) => {
    const reply = data as ConnectVaultReply;
    if (reply?.type === 'connect.vault.reply') pending.get(reply.id)?.(reply.value);
  });
  const request = (operation: ConnectVaultRequest['operation'], value: string) =>
    new Promise<string>((resolve, reject) => {
      const id = randomUUID();
      const finish = (result: string | null) => {
        clearTimeout(timer);
        pending.delete(id);
        if (result) resolve(result);
        else reject(Error('Protected storage is unavailable'));
      };
      const timer = setTimeout(() => finish(null), REPLY_MS);
      timer.unref();
      pending.set(id, finish);
      try {
        port.postMessage({ type: 'connect.vault', id, operation, ...(record ? { record } : {}), value });
      } catch {
        finish(null);
      }
    });
  return { seal: (value) => request('seal', value), open: (sealed) => request('open', sealed) };
}

/** `<dataDir>/connect.json` holds one string that only Electron's safeStorage can open. Never plain text. */
export function connectVault(port: SealerPort, dataDir: string): ConnectVault {
  const file = path.join(dataDir, FILE);
  const { seal, open } = sealer(port);
  return {
    async check() {
      await seal('check');
    },
    async read() {
      const data = await readJson<string | null>(file, null);
      return typeof data === 'string' ? open(data) : null;
    },
    async write(value) {
      await writeJson(file, value === null ? null : await seal(value));
    },
  };
}
