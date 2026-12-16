import type { ChatItem } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import type { ErrorClass } from '../src/modules/agents/backend.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { SettingsStore } from '../src/modules/settings/store.ts';
import { eventually } from './support/eventually.ts';
import { type FakeLive, fakeBackend, type Reply } from './support/fakeBackend.ts';
import { tempDir } from './support/tmp.ts';

async function rig(reply?: Reply) {
  const dataDir = await tempDir();
  const settings = new SettingsStore(dataDir);
  await settings.load();
  const reg = new LiveSessionRegistry({
    dataDir,
    bus: new EventBus(),
    log: createLogger('test', true),
    settings,
    env: () => ({}),
  });
  await reg.load();
  const fb = fakeBackend(reply);
  reg.registerBackend(fb.backend);
  const create = (prompt?: string) =>
    reg.create({
      repoId: 'r',
      cwd: dataDir,
      provider: 'codex',
      backend: 'codex-acp',
      ...(prompt ? { prompt } : {}),
    });
  return { reg, fb, create };
}

const tick = () => new Promise((r) => setTimeout(r, 10));
const failure = (message: string, f: ErrorClass) => Object.assign(new Error(message), { failure: f });
const deferred = () => {
  let reject: (e: Error) => void = () => {};
  const promise = new Promise<void>((_res, rej) => {
    reject = rej;
  });
  return { promise, reject };
};
const userItem = (items: ChatItem[], text: string) =>
  items.find((i): i is Extract<ChatItem, { kind: 'user' }> => i.kind === 'user' && i.text === text);

describe('prompt queue edge cases', () => {
  it('a prompt queued behind one that found the user signed out waits for sign-in instead of being dropped', async () => {
    const { reg, fb, create } = await rig();
    const s = await create();
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    const live = fb.lives[0] as FakeLive;
    const first = deferred();
    const second = deferred();
    live.reply = (text) => (text === 'first' ? first.promise : second.promise);
    await reg.prompt(s.id, 'first', 'desktop');
    live.sink.state('running');
    await reg.prompt(s.id, 'second', 'desktop');
    expect(userItem(reg.items(s.id), 'second')?.delivery).toBe('queued');
    // The first fails signed out (its CLI is closed); the closed CLI then fails the second.
    first.reject(failure('signed out', { code: 'auth-expired' }));
    await reg.waitFor(s.id, ['login-needed'], { timeoutMs: 2000 });
    second.reject(new Error('connection closed'));
    await tick();
    // Sign-in, then Retry: both are sent, in order, and the queued card is marked sent.
    await reg.retry(s.id);
    await eventually(() => fb.lives[1]?.prompts.length === 2, {
      timeoutMs: 2000,
      what: 'both prompts resent',
    });
    expect(fb.lives[1]?.prompts.map((p) => p.text)).toEqual(['first', 'second']);
    await eventually(() => userItem(reg.items(s.id), 'second')?.delivery === 'sent');
    await reg.stopAll();
  });

  it('a rate-limit retry with more prompts queued behind it keeps its own attempt count and gives up after 5', async () => {
    // `first` is always rate limited; `second` once, then it goes through.
    let secondFails = 1;
    const { reg, fb, create } = await rig((text) =>
      text === 'first' || secondFails-- > 0
        ? Promise.reject(failure('slow down', { code: 'rate-limited', retryAfterSec: 0 }))
        : Promise.resolve(),
    );
    // Both prompts wait for the start, so they go out as one batch.
    const start = fb.hold();
    const s = await create('first');
    await reg.prompt(s.id, 'second', 'desktop');
    await tick();
    start.release();
    const live = await eventually(() => fb.lives[0]);
    await eventually(
      () => reg.items(s.id).some((i) => i.kind === 'system' && i.code === 'rate-limited-final'),
      { what: 'the retry to give up' },
    );
    await tick();
    // One send plus 5 retries: the prompts behind it never restarted its count.
    expect(live.prompts.filter((p) => p.text === 'first')).toHaveLength(6);
    expect(live.prompts.filter((p) => p.text === 'second')).toHaveLength(2);
    expect(reg.get(s.id)?.statusLine).toBe('rate limited');
    await reg.stopAll();
  });
});
