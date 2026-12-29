import type { ChatItem, PermissionRequest, SessionSummary, SpawnRequest } from '@aieditor/shared';
import { describe, expect, it, vi } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { ApiError, PausedError } from '../../api/client.ts';
import {
  attentionStores,
  chatSwitch,
  KEPT_CHATS,
  permissionStore,
  sendStore,
  sessionStore,
  spawnStore,
  transcriptError,
  transcriptStores,
} from './data.ts';
import { SEND_TIMEOUT_MS } from './logic.ts';

const ses = (id: string, createdAt: string, o: Partial<SessionSummary> = {}) =>
  ({ id, repoId: 'r', createdAt, title: id, state: 'idle', ...o }) as SessionSummary;
const item = (id: string, text: string) => ({ id, kind: 'agent', text }) as unknown as ChatItem;
const perm = (id: string, sessionId: string) => ({ id, sessionId }) as PermissionRequest;
const spawn = (id: string, task: string) => ({ id, parentSessionId: 'p', task }) as unknown as SpawnRequest;

const open = () => {
  const api = new FakeApi();
  api.state = 'open';
  return api;
};
const ids = (l: Array<{ id: string }>) => l.map((x) => x.id);

it('keeps the newest Claude dialog for this chat and clears it on a phone reconnect', async () => {
  const api = open().answer('native.attention', () => null);
  const store = attentionStores(api, 's');
  const stop = store.subscribe(() => {});
  const prompt = {
    sessionId: 's',
    terminalId: 't',
    transcript: 'ok' as const,
    queued: null,
    dialog: { title: 'Resume this conversation?', options: [], reply: { id: 'one', context: 'Resume?' } },
  };
  api.emit('native.attention', prompt);
  api.emit('native.attention', { ...prompt, sessionId: 'other', dialog: null });
  await flush();
  expect(store.getSnapshot().data).toEqual(prompt);
  api.setState('paused');
  api.setState('open');
  await flush();
  expect(store.getSnapshot().data).toBeNull();
  stop();
});

describe('sessions store', () => {
  it('lists every repository oldest first and keeps that order on events', async () => {
    const api = open().answer('session.list', (p) => {
      expect(p).toEqual({});
      return [ses('b', '2', { repoId: 'other' }), ses('a', '1')];
    });
    const store = sessionStore(api);
    store.subscribe(() => {});
    await flush();
    expect(ids(store.getSnapshot().data)).toEqual(['a', 'b']);
    api.emit('session.created', ses('c', '3'));
    api.emit('session.updated', ses('a', '1', { state: 'running' }));
    expect(ids(store.getSnapshot().data)).toEqual(['a', 'b', 'c']);
    expect(store.getSnapshot().data[0]?.state).toBe('running');
    api.emit('session.removed', { sessionId: 'b' });
    expect(ids(store.getSnapshot().data)).toEqual(['a', 'c']);
  });

  it('is one store for every reader of the same client', () => {
    const api = open();
    expect(sessionStore(api)).toBe(sessionStore(api));
  });
});

describe('transcript store', () => {
  it('loads one session and follows only its items', async () => {
    const api = open().answer('session.get', ({ sessionId }) => ({
      summary: ses(sessionId, '1'),
      items: [item('1', 'hello')],
      cursor: 'c',
      partial: false,
    }));
    const store = transcriptStores(api, 's1');
    store.subscribe(() => {});
    await flush();
    api.emit('session.item', { sessionId: 's2', op: 'append', item: item('x', 'not mine') });
    api.emit('session.item', { sessionId: 's1', op: 'append', item: item('2', 'stream') });
    api.emit('session.item', { sessionId: 's1', op: 'replace', item: item('2', 'streamed') });
    expect(store.getSnapshot().data.map((i) => (i as unknown as { text: string }).text)).toEqual([
      'hello',
      'streamed',
    ]);
  });
});

/** A daemon with one growing transcript per session; the cursor is the number of changes so far. */
function daemon() {
  const api = open();
  const logs = new Map<string, ChatItem[]>();
  /** Answers wait here while `hold` is set. */
  const d = { hold: false, held: [] as Array<() => void>, partial: true };
  const log = (s: string) => logs.get(s) ?? logs.set(s, []).get(s) ?? [];
  api.answer('session.get', ({ sessionId, since }) => {
    const answer = () => {
      const all = log(sessionId);
      const partial = since !== undefined && d.partial;
      const changed = new Set(all.slice(partial ? Number(since) : 0).map((i) => i.id));
      const latest = new Map(all.map((i) => [i.id, i]));
      return {
        summary: ses(sessionId, '1'),
        // Over the wire every item is a new object.
        items: structuredClone([...latest.values()].filter((i) => changed.has(i.id))),
        cursor: String(all.length),
        partial,
      };
    };
    return d.hold ? new Promise((r) => d.held.push(() => r(answer()))) : answer();
  });
  return Object.assign(d, {
    api,
    /** The agent adds or changes an item; `live`: the client hears of it. */
    put(sessionId: string, it: ChatItem, live = true) {
      log(sessionId).push(it);
      if (live) api.emit('session.item', { sessionId, op: 'append', item: it });
    },
    release: async () => {
      for (const answer of d.held.splice(0)) answer();
      await flush();
    },
    gets: () => api.calls.filter((c) => c.method === 'session.get').map((c) => c.params),
  });
}
const texts = (store: { getSnapshot(): { data: ChatItem[] } }) =>
  store.getSnapshot().data.map((i) => (i as unknown as { text: string }).text);
/** Read a chat and leave it again. */
const visit = async (d: ReturnType<typeof daemon>, id: string) => {
  const off = transcriptStores(d.api, id).subscribe(() => {});
  await flush();
  off();
};

describe('session sends', () => {
  it('holds a phone image retry through slow catch-up and accepts a late original', async () => {
    const d = daemon();
    Object.assign(d.api, { role: 'device', requestParts: true });
    let id: string | undefined;
    d.api.answer('session.prompt', ({ clientSendId }) => {
      id = clientSendId;
      throw new Error('dropped');
    });
    const chat = sendStore(d.api, 's');
    const off = chat.subscribe(() => {});
    await flush();
    const images = [{ mimeType: 'image/jpeg' as const, data: 'a' }];
    await chat.send('photo', images);
    off();
    d.hold = true;
    const retry = chat.send('photo', images);
    expect(chat.getSnapshot().pending[0]?.held).toBe(true);
    d.put(
      's',
      { ...landed('photo', id), source: 'device', images: [{ mimeType: 'image/jpeg' }] } as ChatItem,
      false,
    );
    await d.release();
    await expect(retry).resolves.toBe(true);
    expect(d.api.callsOf('session.prompt')).toBe(1);
  });

  it('reuses the phone id only for an explicitly resubmitted unchanged image draft', async () => {
    const d = daemon();
    Object.assign(d.api, { role: 'device', requestParts: true });
    const ids: (string | undefined)[] = [];
    d.api.answer('session.prompt', ({ clientSendId }) => {
      ids.push(clientSendId);
      throw new Error('dropped');
    });
    const chat = sendStore(d.api, 's');
    const off = chat.subscribe(() => {});
    await flush();
    const images = [{ mimeType: 'image/jpeg' as const, data: 'a' }];
    await chat.send('photo', images);
    const previous = chat.getSnapshot().failed[0]?.id;
    await chat.send('photo', [...images]);
    expect(chat.getSnapshot().failed[0]?.id).not.toBe(previous);
    await chat.send('edited', images);
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
    off();
  });
  const landed = (text: string, clientSendId: string | undefined): ChatItem => ({
    kind: 'user',
    id: 'landed',
    at: '2026-01-01T00:00:00Z',
    source: 'desktop',
    text,
    ...(clientSendId ? { clientSendId } : {}),
  });

  it('exposes the send id before an immediate transcript confirmation removes the pending row', async () => {
    const d = daemon();
    const chat = sendStore(d.api, 's');
    const leave = chat.subscribe(() => {});
    await flush();
    const started: string[] = [];
    let matchedAtPrompt = false;
    d.api.answer('session.prompt', ({ text, clientSendId }) => {
      matchedAtPrompt = !!clientSendId && started[0] === clientSendId;
      d.put('s', landed(text, clientSendId));
      return null;
    });
    try {
      const result = chat.send('hello', undefined, (id) => started.push(id));
      expect(chat.getSnapshot().pending).toEqual([]);
      await expect(result).resolves.toBe(true);
      expect(started).toHaveLength(1);
      expect(matchedAtPrompt).toBe(true);
    } finally {
      leave();
    }
  });

  it('keeps an in-flight send through a view change and releases the transcript after confirmation', async () => {
    const d = daemon();
    d.api.answer('session.prompt', () => null);
    const chat = sendStore(d.api, 's');
    const leave = chat.subscribe(() => {});
    await flush();
    const result = chat.send('hello');
    const [pending] = chat.getSnapshot().pending;
    leave();
    expect(d.api.followed).toEqual(['s']);

    const terminal = sendStore(d.api, 's');
    expect(terminal.getSnapshot().pending).toEqual([pending]);
    expect(sendStore(d.api, 'other').getSnapshot().pending).toEqual([]);
    const leaveTerminal = terminal.subscribe(() => {});
    leaveTerminal();

    d.put('s', landed('hello', pending?.clientSendId));
    await expect(result).resolves.toBe(true);
    expect(terminal.getSnapshot().pending).toEqual([]);
    expect(d.api.followed).toEqual([]);
  });

  it('settles an error after the view leaves and keeps the failed send for the next view', async () => {
    const d = daemon();
    let reject!: (e: Error) => void;
    d.api.answer('session.prompt', () => new Promise((_resolve, fail) => (reject = fail)));
    const chat = sendStore(d.api, 's');
    const leave = chat.subscribe(() => {});
    await flush();
    const result = chat.send('recover this');
    leave();
    reject(new ApiError({ code: 'agent_failed', message: 'Refused' }));
    await expect(result).resolves.toBe(false);
    expect(d.api.followed).toEqual([]);
    expect(sendStore(d.api, 's').getSnapshot().failed).toMatchObject([
      { text: 'recover this', reason: 'error' },
    ]);
  });

  it('still times out after leaving the view, and remains pending while the phone is paused', async () => {
    const d = daemon();
    d.api.answer('session.prompt', () => null);
    const chat = sendStore(d.api, 's');
    const leave = chat.subscribe(() => {});
    await flush();
    vi.useFakeTimers();
    try {
      const result = chat.send('wait for me');
      leave();
      d.api.setState('paused');
      await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS * 2);
      expect(chat.getSnapshot().pending).toHaveLength(1);
      d.api.setState('open');
      await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
      await expect(result).resolves.toBe(false);
      expect(chat.getSnapshot().failed).toMatchObject([{ reason: 'timeout' }]);
      expect(d.api.followed).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('confirms a send on return when the phone missed the RPC answer and transcript item', async () => {
    const d = daemon();
    d.api.answer('session.prompt', ({ text, clientSendId }) => {
      d.api.setState('paused');
      d.put('s', landed(text, clientSendId), false);
      throw new PausedError();
    });
    const chat = sendStore(d.api, 's');
    const leave = chat.subscribe(() => {});
    await flush();
    const result = chat.send('landed while away');
    leave();
    await flush();
    expect(chat.getSnapshot().pending).toHaveLength(1);
    d.api.setState('open');
    await expect(result).resolves.toBe(true);
    expect(d.api.followed).toEqual([]);
  });

  it('finishes catch-up and sends once when the last view leaves before the transcript is current', async () => {
    const d = daemon();
    d.api.answer('session.prompt', ({ text, clientSendId }) => {
      d.put('s', landed(text, clientSendId));
      return null;
    });
    await visit(d, 's');
    d.hold = true;
    const chat = sendStore(d.api, 's');
    const leave = chat.subscribe(() => {});
    const result = chat.send('after catch-up');
    leave();
    expect(d.api.callsOf('session.prompt')).toBe(0);
    await d.release();
    await expect(result).resolves.toBe(true);
    expect(d.api.callsOf('session.prompt')).toBe(1);
    expect(d.api.followed).toEqual([]);
  });
});

describe('kept transcripts', () => {
  it('shows a chat that was left at once, then folds in what it missed', async () => {
    const d = daemon();
    d.put('s1', item('1', 'one'));
    d.put('s1', item('2', 'two'));
    const off = transcriptStores(d.api, 's1').subscribe(() => {});
    await flush();
    d.put('s1', item('3', 'three'));
    off();
    expect(d.api.followed).toEqual([]);
    expect(d.api.listeners('session.item')).toBe(0);
    d.put('s1', item('2', 'two, edited'));
    d.put('s1', item('4', 'four'));

    const store = transcriptStores(d.api, 's1');
    const before = store.getSnapshot();
    expect(before.loaded).toBe(true);
    expect(texts(store)).toEqual(['one', 'two', 'three']);
    store.subscribe(() => {});
    expect(d.api.followed).toEqual(['s1']);
    await flush();
    expect(d.gets()).toEqual([{ sessionId: 's1' }, { sessionId: 's1', since: '2' }]);
    expect(texts(store)).toEqual(['one', 'two, edited', 'three', 'four']);
    expect(store.getSnapshot().data[0]).toBe(before.data[0]);
    expect(store.getSnapshot().data[2]).toBe(before.data[2]);
  });

  it('does not render again when nothing is new', async () => {
    const d = daemon();
    d.put('s1', item('1', 'one'));
    const off = transcriptStores(d.api, 's1').subscribe(() => {});
    await flush();
    d.put('s1', item('2', 'two'));
    off();
    const store = transcriptStores(d.api, 's1');
    const before = store.getSnapshot();
    let renders = 0;
    store.subscribe(() => renders++);
    await flush();
    expect(d.gets()).toHaveLength(2);
    expect(renders).toBe(0);
    expect(store.getSnapshot()).toBe(before);
  });

  it('keeps the order when an event overtakes the missed items', async () => {
    const d = daemon();
    d.put('s1', item('1', 'one'));
    await visit(d, 's1');
    d.put('s1', item('2', 'missed'));
    d.hold = true;
    const store = transcriptStores(d.api, 's1');
    store.subscribe(() => {});
    d.put('s1', item('3', 'early'));
    expect(texts(store)).toEqual(['one', 'early']);
    await d.release();
    expect(texts(store)).toEqual(['one', 'missed', 'early']);
    d.put('s1', item('4', 'after'));
    expect(texts(store)).toEqual(['one', 'missed', 'early', 'after']);
  });

  it('an event newer than the answer that it overtook wins, in every kind of load', async () => {
    for (const kept of [false, true]) {
      const d = daemon();
      d.put('s1', item('1', 'one'));
      if (kept) await visit(d, 's1');
      // What the daemon read before the two events below.
      const answer = {
        summary: ses('s1', '1'),
        items: [...(kept ? [] : [item('1', 'one')]), item('2', 'missed'), item('3', 'half')],
        cursor: '3',
        partial: kept,
      };
      let send = () => {};
      d.api.answer('session.get', () => new Promise((r) => (send = () => r(answer))));
      const store = transcriptStores(d.api, 's1');
      store.subscribe(() => {});
      d.api.emit('session.item', { sessionId: 's1', op: 'replace', item: item('3', 'whole') });
      d.api.emit('session.item', { sessionId: 's1', op: 'append', item: item('4', 'next') });
      send();
      await flush();
      expect(texts(store)).toEqual(['one', 'missed', 'whole', 'next']);
    }
  });

  it('a change to an item that the answer dropped does not bring it back', async () => {
    const d = daemon();
    d.put('s1', item('2', 'two'));
    d.hold = true;
    const store = transcriptStores(d.api, 's1');
    store.subscribe(() => {});
    d.api.emit('session.item', { sessionId: 's1', op: 'replace', item: item('1', 'dropped') });
    await d.release();
    expect(texts(store)).toEqual(['two']);
  });

  it('never builds on that wrong order: not when the chat is left, nor when the connection drops', async () => {
    const d = daemon();
    d.put('s1', item('1', 'one'));
    await visit(d, 's1');
    d.put('s1', item('2', 'missed'));
    d.hold = true;
    const off = transcriptStores(d.api, 's1').subscribe(() => {});
    d.put('s1', item('3', 'early'));
    off();
    const store = transcriptStores(d.api, 's1');
    expect(texts(store)).toEqual(['one']);
    store.subscribe(() => {});
    d.put('s1', item('4', 'early too'));
    d.api.setState('offline');
    d.hold = false;
    d.api.setState('open');
    await flush();
    expect(d.gets().slice(1)).toEqual(Array(3).fill({ sessionId: 's1', since: '1' }));
    expect(texts(store)).toEqual(['one', 'missed', 'early', 'early too']);
    await d.release();
    expect(texts(store)).toEqual(['one', 'missed', 'early', 'early too']);
  });

  it('replaces everything when the daemon cannot tell what changed', async () => {
    const d = daemon();
    d.put('s1', item('old', 'old'));
    await visit(d, 's1');
    d.partial = false;
    d.api.answer('session.get', () => ({
      summary: ses('s1', '1'),
      items: [item('new', 'new')],
      cursor: 'other',
      partial: false,
    }));
    const store = transcriptStores(d.api, 's1');
    store.subscribe(() => {});
    await flush();
    expect(texts(store)).toEqual(['new']);
  });

  it('a reconnect loads only what was missed and keeps the chat on screen', async () => {
    const d = daemon();
    d.put('s1', item('1', 'one'));
    const store = transcriptStores(d.api, 's1');
    store.subscribe(() => {});
    await flush();
    const seen: string[][] = [];
    store.subscribe(() => seen.push(texts(store)));
    d.put('s1', item('2', 'two'));
    d.api.setState('paused');
    d.put('s1', item('3', 'three'), false);
    d.api.setState('connecting');
    d.api.setState('open');
    await flush();
    expect(d.gets().at(-1)).toEqual({ sessionId: 's1', since: '1' });
    expect(seen).toEqual([
      ['one', 'two'],
      ['one', 'two', 'three'],
    ]);
  });

  it('drops the chat left longest ago, never one that is open', async () => {
    const d = daemon();
    d.put('open', item('1', 'one'));
    transcriptStores(d.api, 'open').subscribe(() => {});
    await flush();
    for (let i = 0; i <= KEPT_CHATS; i++) {
      d.put(`s${i}`, item('1', 'one'));
      await visit(d, `s${i}`);
      // Read again in between: not the oldest any more.
      if (i === 5) await visit(d, 's0');
    }
    const kept = (id: string) => transcriptStores(d.api, id).getSnapshot().loaded;
    expect(kept('s1')).toBe(false);
    expect(['open', 's0', 's2', `s${KEPT_CHATS}`].map(kept)).toEqual([true, true, true, true]);
  });

  it('forgets a removed session, also one that is open while it goes', async () => {
    const d = daemon();
    for (const id of ['a', 'b']) d.put(id, item('1', 'one'));
    await visit(d, 'a');
    const off = transcriptStores(d.api, 'b').subscribe(() => {});
    await flush();
    d.api.emit('session.removed', { sessionId: 'a' });
    d.api.emit('session.removed', { sessionId: 'b' });
    expect(transcriptStores(d.api, 'a').getSnapshot().loaded).toBe(false);
    expect(texts(transcriptStores(d.api, 'b'))).toEqual(['one']);
    off();
    expect(transcriptStores(d.api, 'b').getSnapshot().loaded).toBe(false);
  });

  it('forgets a session whose removal it missed', async () => {
    const d = daemon();
    for (const id of ['a', 'b', 'c']) {
      d.put(id, item('1', 'one'));
      await visit(d, id);
    }
    const kept = (id: string) => transcriptStores(d.api, id).getSnapshot().loaded;
    // The refreshed list no longer has it.
    d.api.answer('session.list', () => [ses('b', '1'), ses('c', '2')]);
    sessionStore(d.api).subscribe(() => {});
    await flush();
    expect(['a', 'b', 'c'].map(kept)).toEqual([false, true, true]);
    // Or it is opened and turns out to be gone.
    d.api.answer('session.get', () =>
      Promise.reject(new ApiError({ code: 'not_found', message: 'no such session' })),
    );
    await visit(d, 'b');
    expect(['b', 'c'].map(kept)).toEqual([false, true]);
  });

  it('forgets everything when the device is unpaired', async () => {
    const d = daemon();
    for (const id of ['a', 'b']) d.put(id, item('1', 'one'));
    await visit(d, 'a');
    const off = transcriptStores(d.api, 'b').subscribe(() => {});
    await flush();
    d.api.setState('unauthorized');
    off();
    for (const id of ['a', 'b']) expect(transcriptStores(d.api, id).getSnapshot().data).toEqual([]);
  });

  it('a failed refresh keeps the chat; only a session that is gone shows the error', async () => {
    const d = daemon();
    d.put('s1', item('1', 'one'));
    await visit(d, 's1');
    d.api.answer('session.get', () => Promise.reject(new Error('internal')));
    const store = transcriptStores(d.api, 's1');
    store.subscribe(() => {});
    await flush();
    const { data, error } = store.getSnapshot();
    expect(error?.message).toBe('internal');
    expect(transcriptError(data, error)).toBeNull();
    expect(transcriptError([], error)).toBe(error);
    const gone = new ApiError({ code: 'not_found', message: 'no such session' });
    expect(transcriptError(data, gone)).toBe(gone);
  });

  it('tells a sender when the chat is up to date', async () => {
    const d = daemon();
    d.put('s1', item('1', 'one'));
    await visit(d, 's1');
    d.hold = true;
    const store = transcriptStores(d.api, 's1');
    expect(store.whenCurrent()).toBeUndefined();
    const off = store.subscribe(() => {});
    const log: string[] = [];
    void store.whenCurrent()?.then(() => log.push('loaded'));
    await flush();
    expect(log).toEqual([]);
    await d.release();
    expect(log).toEqual(['loaded']);
    expect(store.whenCurrent()).toBeUndefined();

    // Away and back: still waiting, until the load of the new connection is in.
    d.api.setState('paused');
    void store.whenCurrent()?.then(() => log.push('back'));
    d.api.setState('connecting');
    d.api.setState('open');
    await flush();
    expect(log).toEqual(['loaded']);
    await d.release();
    expect(log).toEqual(['loaded', 'back']);

    void store.reload();
    void store.whenCurrent()?.then(() => log.push('left'));
    off();
    await flush();
    expect(log).toEqual(['loaded', 'back', 'left']);
  });
});

describe('permission and spawn stores', () => {
  it('permissions: added on requested, dropped on resolved', async () => {
    const api = open().answer('permission.list', () => [perm('p1', 's1')]);
    const store = permissionStore(api);
    store.subscribe(() => {});
    await flush();
    api.emit('permission.requested', perm('p2', 's2'));
    api.emit('permission.resolved', { requestId: 'p1' } as never);
    expect(ids(store.getSnapshot().data)).toEqual(['p2']);
  });

  it('spawn requests: a repeated request replaces the open one in place', async () => {
    const api = open().answer('hub.spawn.list', () => [spawn('r1', 'a'), spawn('r2', 'b')]);
    const store = spawnStore(api);
    store.subscribe(() => {});
    await flush();
    api.emit('hub.spawnRequested', spawn('r1', 'a2'));
    expect(store.getSnapshot().data.map((r) => (r as unknown as { task: string }).task)).toEqual(['a2', 'b']);
    api.emit('hub.spawnResolved', { requestId: 'r2' } as never);
    expect(ids(store.getSnapshot().data)).toEqual(['r1']);
  });
});

describe('selecting a chat', () => {
  it('starts on press, shares the read with the click and releases a cancelled press', async () => {
    const d = daemon();
    const selection = chatSwitch(d.api);
    const hide = selection.show();
    const current = selection.begin('first');
    selection.press('other');
    expect(current()).toBe(true);
    expect(d.api.followed).toContain('other');
    selection.abandon();
    expect(d.api.followed).toEqual(['first']);
    selection.press('second');
    expect(d.gets()).toHaveLength(3);
    selection.begin('second');
    selection.abandon();
    expect(d.gets()).toHaveLength(3);
    expect(d.api.followed).toEqual(['second']);
    selection.press('third');
    hide();
    expect(d.api.followed).toEqual([]);
    await flush();
  });

  it('expires a press without a click and never treats it as a new selection', () => {
    vi.useFakeTimers();
    try {
      const d = daemon();
      const selection = chatSwitch(d.api);
      selection.press('a');
      selection.press('b');
      expect(d.api.followed).toEqual(['b']);
      expect(selection.pending()).toBe(false);
      vi.advanceTimersByTime(2000);
      expect(d.api.followed).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts the transcript immediately and hands the same live read to the mounted chat', async () => {
    const d = daemon();
    d.hold = true;
    const selection = chatSwitch(d.api);
    const current = selection.begin('s1');
    expect(d.gets()).toEqual([{ sessionId: 's1' }]);
    d.put('s1', item('a', 'during selection'));
    const store = transcriptStores(d.api, 's1');
    const leave = store.subscribe(() => {});
    expect(selection.pending()).toBe(true);
    selection.mounted('s1');
    expect(selection.pending()).toBe(false);
    await d.release();
    expect(current()).toBe(true);
    expect(d.gets()).toHaveLength(1);
    expect(texts(store)).toEqual(['during selection']);
    leave();
    expect(d.api.followed).toEqual([]);
  });

  it('preserves a selection made while hidden without retaining a reader', () => {
    const d = daemon();
    const selection = chatSwitch(d.api);
    const hide = selection.show();
    const old = selection.begin('old');
    hide();
    expect(old()).toBe(false);
    const created = selection.begin('created');
    expect(created()).toBe(true);
    expect(d.api.followed).toEqual([]);
    expect(d.gets()).toHaveLength(1);
    const leave = selection.show();
    selection.begin('next');
    expect(d.api.followed).toEqual(['next']);
    leave();
  });

  it('retires old reads on a faster click, a draft or leaving the tab', async () => {
    const d = daemon();
    d.hold = true;
    const selection = chatSwitch(d.api);
    const slow = selection.begin('slow');
    const fast = selection.begin('fast');
    selection.mounted('slow');
    expect(slow()).toBe(false);
    expect(d.api.followed).toEqual(['fast']);
    selection.cancel();
    await d.release();
    expect(fast()).toBe(false);
    expect(d.api.followed).toEqual([]);
  });
});
