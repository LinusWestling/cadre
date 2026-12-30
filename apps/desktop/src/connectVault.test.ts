import { expect, it, vi } from 'vitest';
import { vaultReply } from './connectVault.ts';

it('fails closed without protected storage and only opens enrollment records', () => {
  const storage = {
    isEncryptionAvailable: vi.fn(() => true),
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: vi.fn(() => Buffer.from('test')),
    decryptString: vi.fn(() => 'unrelated'),
  };
  const store = storage as unknown as Electron.SafeStorage;
  const request = { type: 'connect.vault', id: 'one', operation: 'seal', value: 'simulated' } as const;
  expect(vaultReply(store, request).value).toBe(Buffer.from('test').toString('base64'));
  expect(vaultReply(store, { ...request, operation: 'open' }).value).toBeNull();
  storage.decryptString.mockReturnValueOnce('connect-beta/v1:simulated');
  expect(vaultReply(store, { ...request, operation: 'open' }).value).toBe('simulated');
  storage.isEncryptionAvailable.mockReturnValue(false);
  expect(vaultReply(store, request).value).toBeNull();
  expect(storage.encryptString).toHaveBeenCalledOnce();
});
