import {
  notificationPreferencesSchema,
  type PermissionRequest,
  type SessionSummary,
  type SpawnRequest,
} from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import type { NativeAlert, NativePushSender } from '../src/modules/remote/apns.ts';
import type { Devices } from '../src/modules/remote/devices.ts';
import { GATHER, type GatherTiming } from '../src/modules/remote/gather.ts';
import { PushNotifier } from '../src/modules/remote/notify.ts';
import type { DeclarativePush, WebPushSender } from '../src/modules/remote/webpush.ts';
import { FakeSessionRegistry } from './support/fakeSessions.ts';

/** Waiting for more news has its own tests. */
const AT_ONCE = { quietMs: 0, maxMs: 0 };
const SEC = 1000;
const MIN = 60 * SEC;
const defaultPrefs = () => notificationPreferencesSchema.parse({});
let notifier: PushNotifier | undefined;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  notifier?.dispose();
  vi.useRealTimers();
});

function rig(preferences = defaultPrefs(), gather: GatherTiming = AT_ONCE) {
  const bus = new EventBus();
  const registry = new FakeSessionRegistry(bus);
  const pushed: string[] = [];
  const notes: DeclarativePush['notification'][] = [];
  const listening = new Set<string>();
  const native: NativeAlert[] = [];
  const webTargets = [{ deviceId: 'd1', sub: { endpoint: 'web' } }];
  const nativeTargets = [{ deviceId: 'native', registration: { deviceToken: 'phone', activities: {} } }];
  const connected = new Set(['d1', 'native']);
  const webReady = vi.fn(async () => {});
  const nativeReady = vi.fn(async () => {});
  const sender = {
    send: async (_sub: unknown, msg: DeclarativePush) => {
      pushed.push(msg.notification.title);
      notes.push(msg.notification);
      return { ok: true, gone: false, status: 201 };
    },
  };
  notifier = new PushNotifier({
    gather,
    bus,
    log: createLogger('test', true),
    devices: {
      pushTargets: () => webTargets,
      nativePushTargets: () => nativeTargets,
      notificationPreferences: () => preferences,
    } as unknown as Devices,
    sender: async () => {
      await webReady();
      return sender as unknown as WebPushSender;
    },
    nativeSender: async () =>
      ({
        sendAlert: async (_registration: unknown, alert: NativeAlert) => {
          await nativeReady();
          native.push(alert);
          return { ok: true, status: 200 };
        },
      }) as unknown as NativePushSender,
    repoName: () => 'repo',
    appOrigin: () => 'https://h',
    connectedDeviceIds: (topic) =>
      listening.size && (!topic || listening.has(topic)) ? connected : new Set(),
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
  return {
    bus,
    pushed,
    notes,
    native,
    listening,
    connected,
    webReady,
    nativeReady,
    nativeTargets,
    webTargets,
    set,
    ask,
    pass: (ms: number) => vi.advanceTimersByTimeAsync(ms),
  };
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

  it('does not wait for a server or a watch, and tells of a repeating schedule only once', async () => {
    const r = rig();
    r.set('top', { state: 'running' });
    r.set('top', { lingering: 2 });
    r.set('top', { state: 'idle' });
    await r.pass(31 * SEC);
    expect(r.pushed).toHaveLength(1);
    r.set('top', { state: 'running', scheduled: true });
    r.set('top', { state: 'idle' });
    await r.pass(10 * MIN);
    expect(r.pushed).toHaveLength(1);
    r.set('top', { state: 'running', scheduled: undefined });
    r.set('top', { state: 'idle' });
    await r.pass(31 * SEC);
    expect(r.pushed).toHaveLength(2);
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

describe('phone notification: questions', () => {
  const question = {
    kind: 'question',
    title: 'Private question',
    source: 'claude-hook',
    questions: [{ question: 'Private question', options: [{ label: 'Secret' }], multiSelect: false }],
    options: [
      { kind: 'allow_once', id: 'yes', label: 'Submit' },
      { kind: 'reject_once', id: 'no', label: 'Skip' },
    ],
  } satisfies Partial<PermissionRequest>;

  it('alerts both phones once when a socket sees only session updates, without answers or actions', async () => {
    const r = rig();
    r.listening.add('session.updated');
    r.set('chat', { state: 'running' });
    r.ask('q', 'chat', question);
    r.ask('q', 'chat', question);
    await r.pass(0);
    expect(r.notes).toMatchObject([
      { title: 'Questions', body: 'repo · chat', navigate: 'https://h/?session=chat&req=q' },
    ]);
    expect(r.native).toEqual([
      {
        version: 1,
        kind: 'approval',
        title: 'Questions',
        body: 'repo · chat',
        sessionId: 'chat',
        path: '/?session=chat&req=q',
      },
    ]);
    expect(JSON.stringify(r.notes)).not.toMatch(/Private|Secret/);
  });

  it('sends a child question immediately even when only its kind identifies it', async () => {
    const r = rig();
    r.set('child', { origin: 'hub', parentId: 'parent', state: 'running' });
    r.ask('q', 'child', { kind: 'question' });
    await r.pass(0);
    expect(r.pushed).toEqual(['Questions']);
    expect(r.native).toMatchObject([{ title: 'Questions' }]);
    await r.pass(3 * MIN);
    expect(r.notes).toHaveLength(1);
    expect(r.native).toHaveLength(1);
  });

  it('drops queued alerts when the push destinations are replaced during setup', async () => {
    const r = rig();
    r.ask('q', 'chat', question);
    r.webTargets[0] = { deviceId: 'd1', sub: { endpoint: 'different' } };
    r.nativeTargets[0] = { deviceId: 'native', registration: { deviceToken: 'different', activities: {} } };
    await r.pass(0);
    expect(r.notes).toEqual([]);
    expect(r.native).toEqual([]);
  });

  it('does not drop the native alert during a Live Activity token refresh or wait for web delivery', async () => {
    const r = rig();
    let release = () => {};
    r.webReady.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    r.ask('q', 'chat', question);
    r.nativeTargets[0] = {
      deviceId: 'native',
      registration: { deviceToken: 'phone', activities: { chat: 'new' } },
    };
    await r.pass(0);
    expect(r.native).toMatchObject([{ title: 'Questions' }]);
    expect(r.notes).toEqual([]);
    r.bus.emit('permission.resolved', {
      sessionId: 'chat',
      requestId: 'q',
      outcome: 'selected',
      by: 'device',
    });
    release();
    await r.pass(0);
    expect(r.notes).toEqual([]);
  });

  it('sends only to the phones still due an alert, even with both transports registered', async () => {
    const r = rig();
    r.webTargets.push({ deviceId: 'native', sub: { endpoint: 'also-web' } });
    r.listening.add('permission.requested');
    r.connected.delete('native');
    r.ask('q', 'chat', question);
    await r.pass(0);
    expect(r.native).toHaveLength(1);
    expect(r.notes).toEqual([]);
    r.connected.clear();
    r.bus.emit('devices.changed', []);
    await r.pass(0);
    expect(r.native).toHaveLength(1);
    expect(r.notes).toHaveLength(1);
  });

  it('retries failed web and native sends on a device change only while the question is open', async () => {
    const r = rig();
    r.webReady.mockRejectedValueOnce(new Error('keys unavailable'));
    r.nativeReady.mockRejectedValueOnce(new Error('network unavailable'));
    r.ask('q', 'chat', question);
    await r.pass(0);
    expect(r.notes).toHaveLength(0);
    expect(r.native).toHaveLength(0);
    r.bus.emit('devices.changed', []);
    await r.pass(0);
    expect(r.notes).toHaveLength(1);
    expect(r.native).toHaveLength(1);

    r.webReady.mockRejectedValueOnce(new Error('keys unavailable'));
    r.nativeReady.mockRejectedValueOnce(new Error('network unavailable'));
    r.ask('gone', 'chat', question);
    await r.pass(0);
    r.bus.emit('permission.resolved', {
      sessionId: 'chat',
      requestId: 'gone',
      outcome: 'selected',
      by: 'desktop',
    });
    r.bus.emit('devices.changed', []);
    await r.pass(0);
    expect(r.notes).toHaveLength(1);
    expect(r.native).toHaveLength(1);
  });

  it('alerts once on disconnect for a question still pending, never for a resolved one', async () => {
    const r = rig();
    r.listening.add('session.updated');
    r.listening.add('permission.requested');
    r.set('chat', { state: 'running' });
    r.ask('answered', 'chat', question);
    r.ask('pending', 'chat', question);
    await r.pass(0);
    expect(r.pushed).toEqual([]);
    expect(r.native).toEqual([]);
    r.bus.emit('permission.resolved', {
      sessionId: 'chat',
      requestId: 'answered',
      outcome: 'selected',
      by: 'desktop',
    });
    r.listening.clear();
    r.bus.emit('devices.changed', []);
    r.bus.emit('devices.changed', []);
    await r.pass(0);
    r.bus.emit('devices.changed', []);
    await r.pass(0);
    expect(r.notes).toMatchObject([{ navigate: 'https://h/?session=chat&req=pending' }]);
    expect(r.native).toMatchObject([{ path: '/?session=chat&req=pending' }]);
  });

  it('checks the dialog subscription and forgets a closed dialog before disconnect', async () => {
    const r = rig();
    r.set('chat', { state: 'waiting' });
    const data = { sessionId: 'chat', terminalId: 't', queued: null, transcript: 'ok' as const };
    const dialog = { title: 'Private text', options: [] };
    r.listening.add('session.updated');
    r.listening.add('native.attention');
    r.bus.emit('native.attention', { ...data, dialog });
    await r.pass(0);
    r.bus.emit('native.attention', { ...data, dialog: null });
    r.listening.delete('native.attention');
    r.bus.emit('devices.changed', []);
    await r.pass(0);
    expect(r.pushed).toEqual([]);
    expect(r.native).toEqual([]);
    r.bus.emit('native.attention', { ...data, dialog });
    await r.pass(0);
    expect(r.notes).toMatchObject([{ title: 'Questions', navigate: 'https://h/?session=chat' }]);
    expect(r.native).toMatchObject([{ title: 'Questions', path: '/?session=chat' }]);
  });

  it('honours approval opt-outs made while a question is on screen', async () => {
    const prefs = defaultPrefs();
    const r = rig(prefs);
    r.listening.add('permission.requested');
    r.listening.add('session.updated');
    r.ask('pending', 'chat', question);
    await r.pass(0);
    prefs.standard.approval = false;
    r.listening.clear();
    r.bus.emit('devices.changed', []);
    r.ask('next', 'chat', question);
    await r.pass(0);
    prefs.standard.approval = true;
    r.bus.emit('devices.changed', []);
    await r.pass(0);
    expect(r.pushed).toEqual([]);
    expect(r.native).toEqual([]);
  });
});

describe('phone notification: gathered', () => {
  const answer = (r: ReturnType<typeof rig>, requestId: string, sessionId: string) =>
    r.bus.emit('permission.resolved', { sessionId, requestId, outcome: 'selected', by: 'desktop' } as never);

  it('sends what comes close together as one alert, what needs an answer first', async () => {
    const r = rig(defaultPrefs(), GATHER);
    for (const id of ['a', 'b', 'c', 'd']) r.set(id, { state: 'running' });
    r.set('a', { state: 'idle' });
    // "Finished" waits 30 seconds of its own before it counts.
    await r.pass(31 * SEC);
    r.ask('p1', 'b');
    await r.pass(19 * SEC);
    r.ask('p2', 'c');
    r.ask('p3', 'c');
    r.ask('q', 'd', { kind: 'question' });
    await r.pass(19 * SEC);
    expect(r.pushed).toEqual([]);
    await r.pass(SEC);
    expect(r.notes).toMatchObject([
      {
        title: 'Permission needed',
        body: 'repo · b\nrepo · c\nQuestions: repo · d\n+1 more',
        navigate: 'https://h/',
      },
    ]);
    expect(r.native).toHaveLength(1);
    expect(r.native[0]).toMatchObject({ kind: 'approval', path: '/' });
    expect(r.native[0]).not.toHaveProperty('sessionId');
    await r.pass(10 * MIN);
    expect(r.native).toHaveLength(1);
  });

  it('keeps the buttons and the chat of an alert that stays alone', async () => {
    const r = rig(defaultPrefs(), GATHER);
    r.set('a', { state: 'running' });
    const options = [
      { id: 'yes', kind: 'allow_once', label: 'Allow' },
      { id: 'no', kind: 'reject_once', label: 'Deny' },
    ] as PermissionRequest['options'];
    r.ask('p1', 'a', { options });
    await r.pass(20 * SEC);
    expect(r.native).toMatchObject([{ sessionId: 'a', approval: { requestId: 'p1' } }]);
    r.ask('p2', 'a', { options });
    r.ask('p3', 'a', { options });
    await r.pass(20 * SEC);
    // Two requests of one chat: it opens the chat, and no button can answer the wrong one.
    expect(r.native[1]).toMatchObject({ sessionId: 'a', body: 'repo · a' });
    expect(r.native[1]).not.toHaveProperty('approval');
  });

  it('says nothing about what was dealt with in time', async () => {
    const r = rig(defaultPrefs(), GATHER);
    for (const id of ['a', 'b', 'c']) r.set(id, { state: 'running' });
    r.ask('p1', 'a');
    r.ask('q1', 'b', { kind: 'question' });
    r.ask('p2', 'c');
    await r.pass(10 * SEC);
    answer(r, 'p1', 'a');
    answer(r, 'q1', 'b');
    r.bus.emit('session.removed', { sessionId: 'c' });
    await r.pass(5 * MIN);
    expect(r.pushed).toEqual([]);
    expect(r.native).toEqual([]);
  });

  it('does not say Completed when the work goes on while the alert waits', async () => {
    const r = rig(defaultPrefs(), GATHER);
    r.set('a', { state: 'running' });
    r.set('a', { state: 'idle' });
    await r.pass(35 * SEC);
    r.set('a', { state: 'running' });
    await r.pass(5 * MIN);
    expect(r.pushed).toEqual([]);
    r.set('a', { state: 'idle' });
    await r.pass(51 * SEC);
    expect(r.pushed).toEqual(['Completed']);
  });

  it('is not held back for more than a minute by steady news', async () => {
    const r = rig(defaultPrefs(), GATHER);
    for (let i = 0; i < 6; i++) {
      r.set(`s${i}`, { state: 'running' });
      r.ask(`p${i}`, `s${i}`);
      await r.pass(i < 5 ? 10 * SEC : 9 * SEC);
    }
    expect(r.pushed).toEqual([]);
    await r.pass(SEC);
    expect(r.pushed).toHaveLength(1);
  });

  it('skips a phone that opened the app in the meantime', async () => {
    const r = rig(defaultPrefs(), GATHER);
    r.set('a', { state: 'running' });
    r.ask('p1', 'a');
    await r.pass(5 * SEC);
    r.listening.add('session.updated');
    await r.pass(5 * MIN);
    expect(r.pushed).toEqual([]);
    expect(r.native).toEqual([]);
  });
});
