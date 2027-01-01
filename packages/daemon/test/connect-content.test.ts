import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ConnectAccess, SessionFileData } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import type { Devices } from '../src/modules/remote/devices.ts';
import { saveImages } from '../src/modules/sessions/images.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { computer } from './support/connectComputer.ts';
import { fakeRelay } from './support/connectRelay.ts';
import { eventually } from './support/eventually.ts';

/** A paired phone, a chat and the real session handlers behind the real relay path. */
async function chat() {
  const relay = await fakeRelay();
  const c = await computer(relay);
  registerSessions(c.router, c.ctx, { newWorktree: async () => '' });
  await c.ok('connect.turnOn');
  const phone = await c.pair();
  const session = await c.sessions.create({
    repoId: 'r',
    cwd: c.dataDir,
    provider: 'codex',
    backend: 'codex-acp',
  });
  await c.sessions.setMode(session.id, 'ask');
  const say = (id: string, text: string) =>
    c.bus.emit('session.item', {
      sessionId: session.id,
      op: 'append',
      item: { kind: 'agent', id, at: 'now', text },
    });
  return { relay, c, phone, session, say };
}

it('never lets a newer event overtake a big transcript, while a file on its way delays neither', async () => {
  const { c, phone, session, say } = await chat();
  // Text that does not compress, so the snapshot really takes many messages.
  const noise = () => Buffer.from(crypto.getRandomValues(new Uint8Array(48_000))).toString('base64');
  const items = Array.from({ length: 100 }, (_, i) => ({
    kind: 'agent' as const,
    id: `old-${i}`,
    at: 'now',
    text: noise(),
  }));
  vi.spyOn(c.sessions, 'transcript').mockImplementation(() => ({ items, cursor: 'c', partial: false }));
  const [image] = (
    await saveImages(c.dataDir, session.id, [
      { mimeType: 'image/png', data: Buffer.alloc(4_000_000, 7).toString('base64') },
    ])
  ).refs;
  const { url } = (await phone.call('session.imageUrl', { sessionId: session.id, imageId: image?.id }))
    .result;
  await phone.call('events.subscribe', { topics: ['session.item'], sessions: [session.id] });

  phone.frames.length = 0;
  const file = phone.send('session.fileData', { url });
  say('before', 'x');
  const get = c.router.dispatch.bind(c.router);
  // Newer events keep coming from the moment the answer left, while its many messages are on their way.
  const newer = Array.from({ length: 10 }, (_, i) => `after-${i}`);
  vi.spyOn(c.router, 'dispatch').mockImplementation(async (method, ...rest) => {
    const out = await get(method, ...rest);
    if (method === 'session.get')
      for (const [i, id] of newer.entries()) setTimeout(() => say(id, 'x'), 1 + i * 5);
    return out;
  });
  const snapshot = phone.send('session.get', { sessionId: session.id });
  await phone.answer(snapshot);
  await eventually(() => phone.frames.some((f) => f.data?.item?.id === newer.at(-1)));
  await phone.answer(file);
  const order = phone.frames.map((f) => (f.type === 'event' ? f.data.item.id : f.id));
  const live = order.filter((x) => x !== file);
  expect(live).toEqual(['before', snapshot, ...newer]);
  // The file was asked for first and is larger. It still let the chat through.
  expect(order.indexOf(file)).toBeGreaterThan(order.indexOf('before'));
  expect(phone.frames.find((f) => f.id === snapshot)?.result.items).toHaveLength(100);
});

it('sends a picture both ways: attached to a message, and back from the chat', async () => {
  const { c, phone, session } = await chat();
  const prompt = vi.spyOn(c.sessions, 'prompt');
  const data = Buffer.from(crypto.getRandomValues(new Uint8Array(60_000)))
    .toString('base64')
    .repeat(40);
  const images = [{ mimeType: 'image/jpeg', data }];
  // Stop was tapped right after sending. It must not arrive first.
  const cancel = vi.spyOn(c.sessions, 'cancel');
  const sent = phone.send('session.prompt', { sessionId: session.id, text: 'look', images });
  const stopped = phone.send('session.cancel', { sessionId: session.id });
  expect(await phone.answer(sent)).toMatchObject({ ok: true });
  expect(await phone.answer(stopped)).toMatchObject({ ok: true });
  expect(prompt.mock.calls[0]?.[3]).toEqual(images);
  expect(prompt.mock.invocationCallOrder[0]).toBeLessThan(cancel.mock.invocationCallOrder[0] ?? 0);

  const { refs } = await saveImages(c.dataDir, session.id, [{ mimeType: 'image/jpeg', data }]);
  const link = await phone.call('session.imageUrl', { sessionId: session.id, imageId: refs[0]?.id });
  const out = await phone.call('session.fileData', { url: link.result.url });
  expect(out.result as SessionFileData).toMatchObject({
    mimeType: 'image/jpeg',
    offset: 0,
    size: Buffer.from(data, 'base64').length,
  });
  expect(Buffer.from(out.result.data, 'base64').equals(Buffer.from(data, 'base64'))).toBe(true);
  expect(await phone.call('session.fileData', { url: `${link.result.url}x` })).toMatchObject({
    ok: false,
    error: { code: 'not_found' },
  });
});

it('applies an access change at once, from either side, to that phone alone', async () => {
  const { c, phone, say } = await chat();
  const other = await c.pair();
  const board = (p = phone) => p.call('session.listTasks');
  const access = async (p = phone) => (await p.call('devices.access.get')).result as ConnectAccess;
  const refused = { ok: false, error: { code: 'forbidden' } };
  expect(await access()).toEqual({ access: 'full', locked: false });
  await phone.call('events.subscribe', { topics: ['session.item', 'settings.changed'] });
  expect(await board()).not.toMatchObject(refused);

  // The phone lowers its own access and raises it again.
  expect((await phone.call('devices.access.set', { access: 'limited' })).result).toEqual({
    access: 'limited',
    locked: false,
  });
  expect(await board()).toMatchObject(refused);
  expect(await board(other)).not.toMatchObject(refused);
  const seen = phone.frames.length;
  say('hidden', 'x');
  expect(await access()).toMatchObject({ access: 'limited' });
  expect(phone.frames.slice(seen).some((f) => f.type === 'event')).toBe(false);
  await phone.call('devices.access.set', { access: 'full' });
  expect(await board()).not.toMatchObject(refused);

  // The computer lowers it and locks it. The phone cannot change it back, and a new connection knows.
  await c.ok('devices.setAccess', { deviceId: phone.deviceId, access: 'limited', locked: true });
  expect(await board()).toMatchObject(refused);
  expect(await phone.call('devices.access.set', { access: 'full' })).toMatchObject(refused);
  expect(await phone.call('devices.setAccess', { deviceId: phone.deviceId, locked: false })).toMatchObject(
    refused,
  );
  expect((await c.devices()).map((d) => d.connect)).toEqual([
    { access: 'limited', locked: true },
    { access: 'full', locked: false },
  ]);
  const before = phone.frames.length;
  phone.leave();
  await eventually(() => !phone.connected());
  await phone.dial();
  expect((await phone.next('welcome', before)).app.connect).toEqual({ access: 'limited', locked: true });
  expect(await other.call('devices.access.get')).toMatchObject({ ok: true, result: { access: 'full' } });
});

it('gives an unknown phone the least and refuses an empty change', async () => {
  const { c, phone } = await chat();
  const { ctx } = c;
  await c.ok('devices.setAccess', { deviceId: phone.deviceId, access: 'limited' });
  expect(ctx.auth.devices.access?.(phone.deviceId)).toEqual({ access: 'limited', locked: false });
  expect(ctx.auth.devices.access?.('nobody')).toEqual({ access: 'limited', locked: true });
  expect(await c.call('devices.setAccess', { deviceId: 'nobody', access: 'full' })).toMatchObject({
    ok: false,
  });
  expect(await c.call('devices.setAccess', { deviceId: phone.deviceId })).toMatchObject({ ok: false });
});

it('keeps a restriction that could not be saved, and takes back a widening', async () => {
  const { c, phone } = await chat();
  const file = path.join(c.dataDir, 'devices.json');
  const set = (access: string) => c.call('devices.setAccess', { deviceId: phone.deviceId, access });
  const now = () => c.ctx.auth.devices.access?.(phone.deviceId).access;
  const block = async () => {
    await rename(file, `${file}.kept`);
    await mkdir(file);
    await writeFile(path.join(file, 'in-the-way'), '');
  };
  const unblock = async () => {
    await rm(file, { recursive: true });
    await rename(`${file}.kept`, file);
  };
  await block();
  expect(await set('limited')).toMatchObject({ ok: false });
  expect(now()).toBe('limited');
  await unblock();
  expect(await set('limited')).toMatchObject({ ok: true });
  await block();
  expect(await set('full')).toMatchObject({ ok: false });
  expect(now()).toBe('limited');
  const deviceId = phone.deviceId;
  const change = (params: Partial<ConnectAccess>) => c.call('devices.setAccess', { deviceId, ...params });
  const locked = () => c.ctx.auth.devices.access?.(deviceId);
  const restricted = { access: 'limited', locked: true };
  // A failed widening still applies the lock in the same request.
  expect(await change({ access: 'full', locked: true })).toMatchObject({ ok: false });
  expect(locked()).toEqual(restricted);
  await unblock();
  expect(await change({ access: 'full' })).toMatchObject({ ok: true });
  await block();
  // Apply the restriction but never expose an unlock, even during the write.
  const devices = c.ctx.auth.devices as Devices;
  const saving = devices.setAccess(deviceId, { access: 'limited', locked: false }, 'desktop');
  expect(locked()).toEqual(restricted);
  await expect(saving).rejects.toThrow();
  for (const access of [undefined, 'full'] as const) {
    expect(await change({ locked: false, ...(access ? { access } : {}) })).toMatchObject({ ok: false });
    expect(locked()).toEqual(restricted);
    expect(await phone.call('devices.access.set', { access: 'full' })).toMatchObject({
      error: { code: 'forbidden' },
    });
  }
  await unblock();
  // A write queued right behind the unlock keeps it.
  await Promise.all([
    devices.setAccess(deviceId, { locked: false }, 'desktop'),
    devices.allowNotifications(deviceId, true),
  ]);
  expect(JSON.parse(await readFile(file, 'utf8')).devices[0].connectAccess).toMatchObject({ locked: false });
  expect(await phone.call('devices.access.set', { access: 'full' })).toMatchObject({ ok: true });
});
