import { afterEach, describe, expect, it, vi } from 'vitest';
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
  storage.decryptString.mockReturnValueOnce('connect/v2:simulated');
  expect(vaultReply(store, { ...request, operation: 'open' }).value).toBe('simulated');
  storage.isEncryptionAvailable.mockReturnValue(false);
  expect(vaultReply(store, request).value).toBeNull();
  expect(storage.encryptString).toHaveBeenCalledOnce();
});

describe('the account’s own kind of record', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  afterEach(() => void Object.defineProperty(process, 'platform', platform));
  /** Seals by turning the bytes around, so the sealed text shows nothing. */
  const system = (backend = 'gnome_libsecret') =>
    ({
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => backend,
      encryptString: (text: string) => Buffer.from(text).reverse(),
      decryptString: (data: Buffer) => Buffer.from(data).reverse().toString(),
    }) as unknown as Electron.SafeStorage;
  const ask = (
    store: Electron.SafeStorage,
    operation: 'seal' | 'open',
    value: string | null,
    record?: string,
  ) =>
    vaultReply(store, {
      type: 'connect.vault',
      id: 'one',
      operation,
      ...(record ? { record } : {}),
      value,
    } as never).value;

  it('AP-11.desktop: opens as what it was sealed as, and Connect records from before still open', () => {
    const store = system();
    const account = ask(store, 'seal', 'made up', 'account');
    const phones = ask(store, 'seal', 'made up');
    expect(ask(store, 'open', account, 'account')).toBe('made up');
    expect(ask(store, 'open', phones)).toBe('made up');
    expect(ask(store, 'open', phones, 'account')).toBeNull();
    expect(ask(store, 'open', account)).toBeNull();
    const before = store.encryptString('connect/v2:{"account":null}').toString('base64');
    expect(ask(store, 'open', before)).toBe('{"account":null}');
    expect(ask(store, 'open', before, 'account')).toBeNull();
    for (const other of ['constructor', '__proto__', 'other'])
      expect(ask(store, 'seal', 'made up', other)).toBeNull();
  });

  it('AP-11.desktop: refuses a Linux that would only keep plain text', () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    for (const backend of ['basic_text', 'unknown'])
      for (const record of ['account', undefined])
        expect(ask(system(backend), 'seal', 'made up', record), backend).toBeNull();
    expect(ask(system('kwallet6'), 'seal', 'made up', 'account')).not.toBeNull();
  });
});
