import type { ConnectVaultReply, ConnectVaultRequest } from '@aieditor/shared';

const prefix = 'connect/v2:';
/** An account and its phones, and the sealed form of that. */
const MAX_CHARS = 32 * 1024;

/** Only the forked daemon can reach this handler. No plaintext fallback. */
export function vaultReply(storage: Electron.SafeStorage, message: ConnectVaultRequest): ConnectVaultReply {
  const { id, operation, value } = message;
  const reply: ConnectVaultReply = { type: 'connect.vault.reply', id, value: null };
  try {
    if (typeof value !== 'string' || value.length > MAX_CHARS || !storage.isEncryptionAvailable())
      return reply;
    if (
      process.platform === 'linux' &&
      !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(storage.getSelectedStorageBackend())
    )
      return reply;
    if (operation === 'seal') reply.value = storage.encryptString(prefix + value).toString('base64');
    if (operation === 'open') {
      const plain = storage.decryptString(Buffer.from(value, 'base64'));
      if (plain.startsWith(prefix)) reply.value = plain.slice(prefix.length);
    }
  } catch {
    /* Locked or unsupported keystore. Never forward system errors. */
  }
  return reply;
}
