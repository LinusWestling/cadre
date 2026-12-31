import { chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConnectVaultReply, ConnectVaultRequest } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import { bootDesktopBeta } from '../src/connectBeta.ts';
import { tempDir } from './support/tmp.ts';

const enabled = { CADRE_CONNECT_PRIVATE_BETA: '1' };
const account = '38b02747-0c52-4e75-848e-53989c471815';
const session = 'b'.repeat(43);
const code = 'a'.repeat(43);

function utilityPort() {
  const ciphertext = new Map<string, string>();
  const port = {
    locked: false,
    on: vi.fn((_event: 'message', receive: (event: { data: unknown }) => void) => {
      reply = receive;
    }),
    postMessage: vi.fn(({ id, operation, value }: ConnectVaultRequest) => {
      let result: string | null = null;
      if (!port.locked && operation === 'seal') {
        result = `sealed-${id}`;
        ciphertext.set(result, value);
      } else if (!port.locked) result = ciphertext.get(value) ?? null;
      reply({ data: { type: 'connect.vault.reply', id, value: result } satisfies ConnectVaultReply });
    }),
  };
  let reply: (event: { data: unknown }) => void;
  return port;
}

async function inviteFile(dir: string, mode = 0o600) {
  const inbox = join(dir, 'connect-beta-inbox');
  await mkdir(inbox, { recursive: true, mode: 0o700 });
  const file = join(inbox, 'desktop-invite');
  await writeFile(file, `${code}\n`, { mode });
  await chmod(file, mode);
  return file;
}

it('requires a separate explicit development flag and the private Electron port', async () => {
  const port = utilityPort();
  const request = vi.fn<typeof fetch>();
  const dir = await tempDir();
  expect(await bootDesktopBeta(port, dir, request, {})).toBeUndefined();
  expect(await bootDesktopBeta(port, dir, request, { CADRE_CONNECT_BETA: '1' })).toBeUndefined();
  expect(await bootDesktopBeta(port, dir, request, { ...enabled, CADRE_PACKAGED: '1' })).toBeUndefined();
  expect(await bootDesktopBeta(undefined, dir, request, enabled)).toBeUndefined();
  expect(port.on).not.toHaveBeenCalled();
  expect(port.postMessage).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it.skipIf(!process.getuid)(
  'consumes a protected invite once and restores only a sealed account',
  async () => {
    const port = utilityPort();
    const dir = await tempDir();
    const file = await inviteFile(dir);
    const request = vi.fn<typeof fetch>(async () => {
      await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
      return Response.json({ account, session });
    });
    const host = await bootDesktopBeta(port, dir, request, enabled);
    expect(host?.desktop.account).toBe(account);
    expect(host?.open).toBeUndefined();
    const saved = await readFile(join(dir, 'connect-beta-account.json'), 'utf8');
    expect(JSON.parse(saved)).toMatch(/^sealed-/);
    expect(saved).not.toContain(session);
    expect(saved).not.toContain(code);

    expect((await bootDesktopBeta(port, dir, request, enabled))?.desktop.account).toBe(account);
    expect(request).toHaveBeenCalledOnce();
    port.locked = true;
    expect(await bootDesktopBeta(port, dir, request, enabled)).toBeUndefined();
    expect(request).toHaveBeenCalledOnce();
  },
);

it.skipIf(!process.getuid)(
  'does not send an invite from a public file, symlink or locked vault',
  async () => {
    const port = utilityPort();
    const dir = await tempDir();
    const request = vi.fn<typeof fetch>();
    expect(await bootDesktopBeta(port, dir, request, enabled)).toBeUndefined();
    const file = await inviteFile(dir, 0o644);
    expect(await bootDesktopBeta(port, dir, request, enabled)).toBeUndefined();
    expect(port.postMessage).not.toHaveBeenCalled();

    const alternate = await tempDir();
    const target = await inviteFile(alternate);
    const symlinkDir = await tempDir();
    const inbox = join(symlinkDir, 'connect-beta-inbox');
    await mkdir(inbox, { mode: 0o700 });
    await symlink(target, join(inbox, 'desktop-invite'));
    expect(await bootDesktopBeta(port, symlinkDir, request, enabled)).toBeUndefined();
    expect(port.postMessage).not.toHaveBeenCalled();

    await chmod(file, 0o600);
    port.locked = true;
    expect(await bootDesktopBeta(port, dir, request, enabled)).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
    expect(await readFile(file, 'utf8')).toBe(`${code}\n`);
  },
);

it.skipIf(!process.getuid)(
  'never replays a timed-out redemption or replaces saved access on failure',
  async () => {
    const port = utilityPort();
    const dir = await tempDir();
    await inviteFile(dir);
    const request = vi.fn<typeof fetch>();
    request.mockResolvedValueOnce(Response.json({ account, session }));
    expect((await bootDesktopBeta(port, dir, request, enabled))?.desktop.account).toBe(account);

    await inviteFile(dir);
    request.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    expect((await bootDesktopBeta(port, dir, request, enabled))?.desktop.account).toBe(account);
    expect((await bootDesktopBeta(port, dir, request, enabled))?.desktop.account).toBe(account);
    expect(request).toHaveBeenCalledTimes(2);
  },
);
