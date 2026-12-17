import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ChatItem } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import type { Transcript } from '../src/modules/sessions/timeline.ts';
import {
  MAX_ITEMS,
  newTimeline,
  putItem,
  settleItems,
  transcriptSince,
} from '../src/modules/sessions/timeline.ts';
import { testContext } from './support/context.ts';
import { fakeBackend } from './support/fakeBackend.ts';

const at = '2026-01-01T00:00:00.000Z';
const agent = (id: string, text = id, streaming = false): ChatItem => ({
  kind: 'agent',
  id,
  at,
  text,
  ...(streaming ? { streaming } : {}),
});
const ids = (t: Transcript) => t.items.map((i) => i.id);

describe('transcript changes since a cursor', () => {
  it('holds what was added, replaced or settled, in transcript order', () => {
    const t = newTimeline([agent('a'), agent('b', 'b', true), agent('c')]);
    const first = transcriptSince(t);
    expect(first).toMatchObject({ partial: false });
    expect(ids(first)).toEqual(['a', 'b', 'c']);

    putItem(t, agent('d'));
    putItem(t, agent('a', 'changed'));
    const second = transcriptSince(t, first.cursor);
    expect(second.partial).toBe(true);
    expect(second.items).toEqual([agent('a', 'changed'), agent('d')]);

    settleItems(t);
    const third = transcriptSince(t, second.cursor);
    expect(third).toMatchObject({ partial: true, items: [{ id: 'b', streaming: false }] });
    // An older cursor still gets everything after it.
    expect(ids(transcriptSince(t, first.cursor))).toEqual(['a', 'b', 'd']);
  });

  it('is empty when nothing changed', () => {
    const t = newTimeline([agent('a')]);
    const { cursor } = transcriptSince(t);
    expect(transcriptSince(t, cursor)).toEqual({ items: [], cursor, partial: true });
  });

  it('is the whole transcript for a cursor it does not know', () => {
    const t = newTimeline([agent('a')]);
    const { cursor } = transcriptSince(t);
    const epoch = cursor.slice(0, cursor.lastIndexOf('.'));
    const other = transcriptSince(newTimeline([agent('a')])).cursor;
    for (const since of [
      other,
      '',
      'garbage',
      epoch,
      `${epoch}.`,
      `${epoch}.-1`,
      `${epoch}.x`,
      `${epoch}.99`,
    ])
      expect(transcriptSince(t, since), since).toEqual({ items: t.items, cursor, partial: false });
  });

  it('is the whole transcript once items were dropped after the cursor', () => {
    const t = newTimeline(Array.from({ length: MAX_ITEMS }, (_, i) => agent(`i${i}`)));
    const before = transcriptSince(t).cursor;
    putItem(t, agent('new'));
    const full = transcriptSince(t, before);
    expect(full.partial).toBe(false);
    expect(full.items).toHaveLength(MAX_ITEMS);
    expect(full.items[0]?.id).toBe('i1');
    // After the drop, changes can be told again.
    putItem(t, agent('i5', 'changed'));
    expect(transcriptSince(t, full.cursor)).toMatchObject({ partial: true, items: [{ id: 'i5' }] });
  });
});

describe('session.get with a cursor', () => {
  it('answers with the changes, keeps revisions out of events and files, and starts over after a restart', async () => {
    const { ctx, router, bus, settings, dataDir, events, call } = await testContext();
    const reg = new LiveSessionRegistry({ dataDir, bus, log: ctx.log, settings, env: () => ({}) });
    await reg.load();
    ctx.sessions = reg;
    registerSessions(router, ctx, { newWorktree: async () => dataDir });
    const fb = fakeBackend();
    reg.registerBackend(fb.backend);
    const s = await reg.create({ repoId: 'r', cwd: dataDir, provider: 'codex', backend: 'codex-acp' });
    await reg.waitFor(s.id, ['idle'], { timeoutMs: 2000 });
    const get = async (since?: string) => {
      const res = await call('session.get', { sessionId: s.id, ...(since ? { since } : {}) });
      if (!res.ok) throw new Error(res.error.message);
      return res.result as Transcript;
    };

    const sink = fb.lives[0]?.sink;
    sink?.item('append', agent('a'));
    const first = await get();
    expect(first).toMatchObject({ partial: false, summary: { id: s.id } });
    sink?.item('append', agent('b', 'b', true));
    expect(await get(first.cursor)).toMatchObject({ partial: true, items: [{ id: 'b' }] });

    // Archiving settles the streaming reply: that is a change too.
    const second = await get(first.cursor);
    await reg.archive(s.id, true);
    const settled = await get(second.cursor);
    expect(settled).toMatchObject({ partial: true, items: [{ id: 'b', streaming: false }] });

    await reg.stopAll();
    const epoch = first.cursor.slice(0, first.cursor.lastIndexOf('.'));
    const file = await readFile(path.join(dataDir, 'sessions', `${s.id}.json`), 'utf8');
    expect(Object.keys(JSON.parse(file)).sort()).toEqual(['items', 'summary']);
    expect(file).not.toContain(epoch);
    expect(JSON.stringify(events)).not.toContain(epoch);

    const next = new LiveSessionRegistry({ dataDir, bus: new EventBus(), log: ctx.log, settings });
    await next.load();
    const reloaded = next.transcript(s.id, settled.cursor);
    expect(reloaded.partial).toBe(false);
    expect(ids(reloaded)).toEqual(['a', 'b']);
    await next.stopAll();
  });
});
