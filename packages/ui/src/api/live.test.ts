import type { ChatItem, SessionSummary } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { FakeApi, flush } from '../../test/support/fakeApi.ts';
import {
  createLiveStore,
  createLiveValue,
  LiveStore,
  listSource,
  liveFamily,
  mergeById,
  upsertById,
} from './live.ts';

const ses = (id: string, createdAt: string, o: Partial<SessionSummary> = {}) =>
  ({ id, repoId: 'r', createdAt, title: id, state: 'idle', ...o }) as SessionSummary;
const text = (id: string, t: string) => ({ id, kind: 'agent', text: t }) as unknown as ChatItem;

const sessionSpec = {
  method: 'session.list' as const,
  params: {},
  id: (s: SessionSummary) => s.id,
  upsertOn: { 'session.created': true, 'session.updated': true } as const,
  removeOn: { 'session.removed': (e: { sessionId: string }) => e.sessionId },
  sort: (a: SessionSummary, b: SessionSummary) => a.createdAt.localeCompare(b.createdAt),
};

describe('upsertById', () => {
  it('replaces in place or appends', () => {
    const l = [
      { id: 'a', v: 1 },
      { id: 'b', v: 1 },
    ];
    expect(upsertById(l, { id: 'a', v: 2 }, (x) => x.id)).toEqual([
      { id: 'a', v: 2 },
      { id: 'b', v: 1 },
    ]);
    expect(upsertById(l, { id: 'c', v: 1 }, (x) => x.id).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('mergeById', () => {
  const id = (x: { id: string }) => x.id;
  it('puts changed items in place and new ones at the end, and keeps the identity of the rest', () => {
    const l = [
      { id: 'a', v: 1 },
      { id: 'b', v: 1 },
      { id: 'c', v: 1 },
    ];
    const items = [
      { id: 'a', v: 1 },
      { id: 'b', v: 2 },
      { id: 'd', v: 1 },
      { id: 'e', v: 1 },
    ];
    const next = mergeById(l, items, id);
    expect(next.map((x) => `${x.id}${x.v}`)).toEqual(['a1', 'b2', 'c1', 'd1', 'e1']);
    expect(next[0]).toBe(l[0]);
    expect(next[2]).toBe(l[2]);
  });

  it('is the same list when nothing really changed', () => {
    const l = [{ id: 'a', v: 1 }];
    expect(mergeById(l, [], id)).toBe(l);
    expect(mergeById(l, [{ id: 'a', v: 1 }], id)).toBe(l);
  });
});

describe('LiveStore (list)', () => {
  const make = (api: FakeApi) => new LiveStore(api, listSource(sessionSpec, api, ''));

  it('waits for the connection, loads once open, then follows events', async () => {
    const api = new FakeApi().answer('session.list', () => [ses('b', '2'), ses('a', '1')]);
    const store = make(api);
    let n = 0;
    store.subscribe(() => n++);
    expect(api.callsOf('session.list')).toBe(0);
    api.setState('open');
    await flush();
    expect(store.getSnapshot().loaded).toBe(true);
    expect(store.getSnapshot().data.map((s) => s.id)).toEqual(['a', 'b']);

    api.emit('session.created', ses('c', '0'));
    expect(store.getSnapshot().data.map((s) => s.id)).toEqual(['c', 'a', 'b']);
    api.emit('session.updated', ses('a', '1', { title: 'renamed' }));
    expect(store.getSnapshot().data.find((s) => s.id === 'a')?.title).toBe('renamed');
    // An update for a session the list missed (created while disconnected) is added, not dropped.
    api.emit('session.updated', ses('d', '3'));
    expect(store.getSnapshot().data.map((s) => s.id)).toEqual(['c', 'a', 'b', 'd']);
    api.emit('session.removed', { sessionId: 'b' });
    expect(store.getSnapshot().data.map((s) => s.id)).toEqual(['c', 'a', 'd']);
    const before = n;
    api.emit('session.removed', { sessionId: 'nope' });
    expect(n).toBe(before);
  });

  it('loads again on every reconnect and keeps the last list on a failed load', async () => {
    let answer: SessionSummary[] | Error = [ses('a', '1')];
    const api = new FakeApi().answer('session.list', () => {
      if (answer instanceof Error) throw answer;
      return answer;
    });
    api.state = 'open';
    const store = make(api);
    store.subscribe(() => {});
    await flush();
    answer = [ses('a', '1'), ses('b', '2')];
    api.setState('offline');
    api.setState('open');
    await flush();
    expect(api.callsOf('session.list')).toBe(2);
    expect(store.getSnapshot().data).toHaveLength(2);

    answer = new Error('boom');
    await expect(store.reload()).rejects.toThrow('boom');
    expect(store.getSnapshot().error?.message).toBe('boom');
    expect(store.getSnapshot().data).toHaveLength(2);
  });

  it('replays creates, replacements and removals over a reconnect snapshot', async () => {
    const api = new FakeApi().answer('session.list', () => [ses('old', '1')]);
    api.state = 'open';
    const received: string[][] = [];
    const source = listSource(
      { ...sessionSpec, onLoad: (_, rows) => received.push(rows.map((s) => s.title)) },
      api,
      '',
    );
    const store = new LiveStore(api, source);
    store.subscribe(() => {});
    await flush();
    let answer!: (rows: SessionSummary[]) => void;
    api.answer(
      'session.list',
      () =>
        new Promise<SessionSummary[]>((resolve) => {
          answer = resolve;
        }),
    );
    api.setState('offline');
    api.setState('open');
    api.emit('session.created', ses('new', '3'));
    api.emit('session.updated', ses('changed', '2', { title: 'renamed' }));
    api.emit('session.removed', { sessionId: 'old' });
    answer([ses('old', '1'), ses('changed', '2')]);
    await flush();
    expect(store.getSnapshot().data.map((s) => s.title)).toEqual(['renamed', 'new']);
    expect(received.at(-1)).toEqual(['renamed', 'new']);
  });

  it('takes a load cut off by the connection for no answer at all', async () => {
    let fail: (e: Error) => void = () => {};
    const api = new FakeApi().answer('session.list', () => new Promise((_, r) => (fail = r)));
    api.state = 'open';
    const store = make(api);
    store.subscribe(() => {});
    api.state = 'offline';
    fail(new Error('disconnected'));
    await flush();
    expect(store.getSnapshot()).toMatchObject({ loaded: false, error: undefined });
  });

  it('drops an answer that a newer load or set overtook', async () => {
    const pending: Array<(l: SessionSummary[]) => void> = [];
    const api = new FakeApi().answer('session.list', () => new Promise((r) => pending.push(r)));
    api.state = 'open';
    const store = make(api);
    store.subscribe(() => {});
    void store.reload();
    pending[1]?.([ses('new', '2')]);
    pending[0]?.([ses('old', '1')]);
    await flush();
    expect(store.getSnapshot().data.map((s) => s.id)).toEqual(['new']);
    void store.reload();
    store.set([ses('set', '3')]);
    pending[2]?.([ses('late', '4')]);
    await flush();
    expect(store.getSnapshot().data.map((s) => s.id)).toEqual(['set']);
  });
});

describe('liveFamily', () => {
  const transcript = {
    method: 'session.get' as const,
    params: (sessionId: string) => ({ sessionId }),
    select: (r: { items: ChatItem[] }) => r.items,
    id: (i: ChatItem) => i.id,
    upsertOn: {
      'session.item': (e: { sessionId: string; item: ChatItem }, key: string) =>
        e.sessionId === key ? e.item : null,
    },
  };

  it('shares one store per ApiClient and key, and keeps events to their key', async () => {
    const api = new FakeApi().answer('session.get', ({ sessionId }) => ({
      summary: ses(sessionId, '1'),
      items: [text(`${sessionId}-1`, 'hi')],
      cursor: 'c',
      partial: false,
    }));
    api.state = 'open';
    const family = liveFamily((a, key) => listSource(transcript, a, key), true);
    const a = family(api, 's1');
    expect(family(api, 's1')).toBe(a);
    expect(family(new FakeApi(), 's1')).not.toBe(a);
    const b = family(api, 's2');
    a.subscribe(() => {});
    b.subscribe(() => {});
    await flush();
    expect(api.calls.map((c) => c.params)).toEqual([{ sessionId: 's1' }, { sessionId: 's2' }]);

    api.emit('session.item', { sessionId: 's1', op: 'append', item: text('s1-2', 'more') });
    api.emit('session.item', { sessionId: 's1', op: 'replace', item: text('s1-1', 'edited') });
    expect(a.getSnapshot().data.map((i) => (i as unknown as { text: string }).text)).toEqual([
      'edited',
      'more',
    ]);
    expect(b.getSnapshot().data).toHaveLength(1);
  });

  it('a keyed store leaves the family when its last reader leaves, and comes back on resubscribe', async () => {
    const api = new FakeApi().answer('session.get', () => ({
      summary: ses('s', '1'),
      items: [],
      cursor: 'c',
      partial: false,
    }));
    api.state = 'open';
    const family = liveFamily((a, key) => listSource(transcript, a, key), true);
    const a = family(api, 's1');
    const off = a.subscribe(() => {});
    expect(api.listeners('session.item')).toBe(1);
    off();
    expect(api.listeners('session.item')).toBe(0);
    expect(family(api, 's1')).not.toBe(a);
    // StrictMode subscribes again with the store it already holds: it rejoins the family.
    const a2 = family(api, 's9');
    a2.subscribe(() => {})();
    a2.subscribe(() => {});
    expect(family(api, 's9')).toBe(a2);
  });

  it('an unkeyed store stays alive without readers', () => {
    const api = new FakeApi();
    const family = liveFamily((a) => listSource(sessionSpec, a, ''), false);
    const s = family(api);
    s.subscribe(() => {})();
    expect(family(api)).toBe(s);
    expect(api.listeners('session.created')).toBe(1);
  });
});

describe('createLiveStore / createLiveValue', () => {
  it('is one store per ApiClient for every reader', () => {
    const things = createLiveStore(sessionSpec);
    const api = new FakeApi();
    expect(things(api)).toBe(things(api));
  });

  it('a value store replaces its value on events', async () => {
    const settings = createLiveValue({
      method: 'settings.get',
      params: {},
      on: { 'settings.changed': (s) => s },
    });
    const api = new FakeApi().answer('settings.get', () => ({ defaultMode: 'ask' }) as never);
    api.state = 'open';
    const store = settings(api);
    store.subscribe(() => {});
    await flush();
    expect(store.getSnapshot().data).toEqual({ defaultMode: 'ask' });
    api.emit('settings.changed', { defaultMode: 'plan' } as never);
    expect(store.getSnapshot().data).toEqual({ defaultMode: 'plan' });
  });

  it('asks again on an event that only says that something changed, and the newest answer wins', async () => {
    const account = createLiveValue({ method: 'account.status', params: {}, reloadOn: 'account.changed' });
    const replies: Array<(v: null) => void> = [];
    const api = new FakeApi().answer('account.status', () => new Promise((r) => replies.push(r as never)));
    api.state = 'open';
    const store = account(api);
    store.subscribe(() => {});
    api.emit('account.changed', null);
    expect(replies).toHaveLength(2);
    replies[1]?.({ state: 'finishing', available: true } as never);
    replies[0]?.({ state: 'out', available: true } as never);
    await flush();
    expect(store.getSnapshot().data).toEqual({ state: 'finishing', available: true });
  });

  it('only accepts `true` for topics whose payload is the item', () => {
    createLiveStore({
      ...sessionSpec,
      // @ts-expect-error session.removed carries { sessionId }, not a SessionSummary
      upsertOn: { 'session.removed': true },
    });
  });
});
