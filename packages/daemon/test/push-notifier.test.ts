import {
  notificationPreferencesSchema,
  type PermissionRequest,
  type SessionSummary,
  type SpawnRequest,
} from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import type { Devices } from '../src/modules/remote/devices.ts';
import { PushNotifier } from '../src/modules/remote/notify.ts';
import type { DeclarativePush, WebPushSender } from '../src/modules/remote/webpush.ts';
import { FakeSessionRegistry } from './support/fakeSessions.ts';

const SEC = 1000;
const MIN = 60 * SEC;
const defaultPrefs = () => notificationPreferencesSchema.parse({});
let notifier: PushNotifier | undefined;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  notifier?.dispose();
  vi.useRealTimers();
});

function rig(preferences = defaultPrefs()) {
  const bus = new EventBus();
  const registry = new FakeSessionRegistry(bus);
  const pushed: string[] = [];
  const notes: DeclarativePush['notification'][] = [];
  const sender = {
    send: async (_sub: unknown, msg: DeclarativePush) => {
      pushed.push(msg.notification.title);
      notes.push(msg.notification);
      return { ok: true, gone: false, status: 201 };
    },
  };
  notifier = new PushNotifier({
    bus,
    log: createLogger('test', true),
    devices: {
      pushTargets: () => [{ deviceId: 'd1', sub: {} }],
      nativePushTargets: () => [],
      notificationPreferences: () => preferences,
    } as unknown as Devices,
    sender: async () => sender as unknown as WebPushSender,
    repoName: () => 'repo',
    appOrigin: () => 'https://h',
    connectedDeviceIds: () => new Set(),
    sessions: () => registry.list(),
    // The real policy has its own test (hub.test.ts).
    agentMayAnswer: (r) => registry.get(r.sessionId)?.origin === 'hub' && !r.questions,
  });
  /** A session is now like this (the rest as it was). */
  const set = (id: string, patch: Partial<SessionSummary>) => {
    const old = registry.get(id);
    const s = {
      id,
      repoId: 'r',
      provider: 'claude',
      title: id,
      origin: 'user',
      ...old,
      ...patch,
    } as SessionSummary;
    registry.sessions.set(id, { summary: s, items: [] });
    bus.emit(old ? 'session.updated' : 'session.created', s);
  };
  const ask = (id: string, sessionId: string, over: Partial<PermissionRequest> = {}) =>
    bus.emit('permission.requested', {
      id,
      sessionId,
      title: 'Run it',
      kind: 'shell',
      detail: {},
      options: [],
      source: 'acp',
      createdAt: '',
      ...over,
    } as PermissionRequest);
  return { bus, pushed, notes, set, ask, pass: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
}

describe('phone notification: finished', () => {
  it('respects disabled completion alerts on web push', async () => {
    const r = rig(notificationPreferencesSchema.parse({ standard: { finished: false } }));
    r.set('top', { state: 'running' });
    r.set('top', { state: 'done' });
    await r.pass(MIN);
    expect(r.pushed).toEqual([]);
  });

  it('comes once, when the parent and everything it started are done', async () => {
    const r = rig();
    r.set('top', { state: 'running' });
    r.set('kid', { state: 'running', origin: 'hub', parentId: 'top' });
    r.set('low', { state: 'running', origin: 'hub', parentId: 'kid' });
    // The parent hands off and ends its turn; every report wakes it for another one.
    r.set('top', { state: 'idle' });
    await r.pass(10 * MIN);
    r.set('kid', { state: 'idle' });
    await r.pass(5 * SEC);
    r.set('top', { state: 'running' });
    r.set('top', { state: 'idle' });
    await r.pass(10 * MIN);
    expect(r.pushed).toEqual([]);
    r.set('low', { state: 'done' });
    // Its report is on the way: not quiet yet.
    await r.pass(20 * SEC);
    r.set('top', { state: 'running' });
    await r.pass(MIN);
    r.set('top', { state: 'idle' });
    expect(r.pushed).toEqual([]);
    await r.pass(31 * SEC);
    expect(r.pushed).toEqual(['Completed']);
    r.set('top', { title: 'New title' });
    await r.pass(10 * MIN);
    expect(r.pushed).toHaveLength(1);
  });

  it('waits for background tasks and monitors', async () => {
    const r = rig();
    r.set('top', { state: 'running' });
    r.set('top', { background: 1 });
    r.set('top', { state: 'idle' });
    await r.pass(20 * MIN);
    expect(r.pushed).toEqual([]);
    r.set('top', { background: undefined });
    await r.pass(31 * SEC);
    expect(r.pushed).toHaveLength(1);
  });

  it('waits for a spawn request without an answer, and for a child on a usage limit', async () => {
    const r = rig();
    r.set('top', { state: 'running' });
    r.bus.emit('hub.spawnRequested', {
      id: 'sp',
      parentSessionId: 'top',
      provider: 'codex',
      state: 'queued',
    } as SpawnRequest);
    r.set('top', { state: 'idle' });
    await r.pass(5 * MIN);
    r.set('kid', { state: 'paused', origin: 'hub', parentId: 'top' });
    r.bus.emit('hub.spawnResolved', { requestId: 'sp', approved: true, by: 'auto-delegate' });
    await r.pass(5 * MIN);
    expect(r.pushed).toEqual([]);
    r.set('kid', { archived: true, state: 'done' });
    await r.pass(31 * SEC);
    expect(r.pushed).toHaveLength(1);
  });

  it('does not come for a session the user stopped, or that failed', async () => {
    const r = rig();
    for (const [id, end] of [
      ['stopped', { state: 'idle', statusLine: 'stopped' }],
      ['failed', { state: 'error' }],
    ] as const) {
      r.set(id, { state: 'running' });
      r.set(`${id}-kid`, { state: 'running', origin: 'hub', parentId: id });
      r.set(id, { state: 'idle' });
      r.set(id, { state: 'running' });
      r.set(id, end);
      r.set(`${id}-kid`, { state: 'done' });
    }
    await r.pass(5 * MIN);
    expect(r.pushed).toEqual([]);
  });
});

describe('phone notification: finished, unusual orders', () => {
  it('waits for a session at work again under an archived one', async () => {
    const r = rig();
    r.set('top', { state: 'running' });
    r.set('kid', { state: 'done', origin: 'hub', parentId: 'top', archived: true });
    r.set('low', { state: 'running', origin: 'hub', parentId: 'kid' });
    r.set('top', { state: 'idle' });
    await r.pass(5 * MIN);
    expect(r.pushed).toEqual([]);
    r.set('low', { state: 'idle' });
    await r.pass(31 * SEC);
    expect(r.pushed).toHaveLength(1);
  });

  it('does not come after a restart that the user stopped', async () => {
    const r = rig();
    r.set('top', { state: 'running' });
    r.set('kid', { state: 'paused', origin: 'hub', parentId: 'top' });
    r.set('top', { state: 'idle' });
    r.set('top', { state: 'starting' });
    r.set('top', { state: 'idle', statusLine: 'stopped' });
    r.set('kid', { state: 'done', archived: true });
    await r.pass(5 * MIN);
    expect(r.pushed).toEqual([]);
  });
});

describe('phone notification: permission', () => {
  it('comes at once when only the user can answer', async () => {
    const r = rig();
    r.set('top', { state: 'running' });
    r.set('kid', { state: 'running', origin: 'hub', parentId: 'top' });
    r.ask('p1', 'top');
    r.ask('p2', 'kid', { questions: [] });
    await r.pass(0);
    expect(r.pushed).toEqual(['Permission needed', 'Questions']);
  });

  it('leaves a child to its parent first, and comes only when that does not answer', async () => {
    const r = rig();
    r.set('top', { state: 'running' });
    r.set('kid', { state: 'running', origin: 'hub', parentId: 'top' });
    r.ask('answered', 'kid');
    await r.pass(MIN);
    r.bus.emit('permission.resolved', {
      sessionId: 'kid',
      requestId: 'answered',
      outcome: 'allowed',
      by: 'agent',
    } as never);
    await r.pass(10 * MIN);
    expect(r.pushed).toEqual([]);
    r.ask('ignored', 'kid');
    await r.pass(2 * MIN + SEC);
    expect(r.pushed).toEqual(['Permission needed']);
  });
});

it('keeps question text, commands and guidance out of alerts and links to the right chat', async () => {
  const r = rig();
  r.set('s', { state: 'running', title: '/delegate /task  Store   review' });
  r.ask('a', 's', { kind: 'question', title: 'Private question' });
  r.ask('b', 's', { detail: { command: 'secret' } });
  r.set('s', { state: 'idle', title: '[Cadre guidance] secret' });
  await r.pass(MIN);
  expect(r.notes).toMatchObject([
    { title: 'Questions', body: 'repo · Store review', navigate: 'https://h/?session=s&req=a' },
    { title: 'Permission needed', body: 'repo · Store review', navigate: 'https://h/?session=s&req=b' },
    { title: 'Completed', body: 'repo', navigate: 'https://h/?session=s' },
  ]);
});

it('sends one Questions alert per Claude dialog, even when the cursor moves', async () => {
  const r = rig();
  r.set('chat', { state: 'waiting', title: '/app-audit-appstore /delegate /task' });
  const show = (title: string | null) =>
    r.bus.emit('native.attention', {
      sessionId: 'chat',
      terminalId: 't',
      dialog: title ? { title, options: [] } : null,
      queued: 'private message',
      transcript: 'ok',
    });
  show('Resume this conversation?');
  show('Next page');
  await r.pass(0);
  expect(r.notes).toMatchObject([{ title: 'Questions', body: 'repo', navigate: 'https://h/?session=chat' }]);
  show(null);
  show('Another question');
  await r.pass(0);
  expect(r.pushed).toEqual(['Questions', 'Questions']);
});

it('holds Completed while a dialog waits and only sends it once the dialog closes', async () => {
  const r = rig();
  r.set('chat', { state: 'running' });
  r.set('chat', { state: 'idle' });
  const data = { sessionId: 'chat', terminalId: 't', queued: null, transcript: 'ok' as const };
  r.bus.emit('native.attention', { ...data, dialog: { title: 'Resume?', options: [] } });
  await r.pass(MIN);
  expect(r.pushed).toEqual(['Questions']);
  r.bus.emit('native.attention', { ...data, dialog: null });
  await r.pass(MIN);
  expect(r.pushed).toEqual(['Questions', 'Completed']);
});
