import type { ChatItem, PermissionRequest, SessionSummary, SpawnRequest, ToolCall } from '@aieditor/shared';
import { describe, expect, it, vi } from 'vitest';
import { FakeApi } from '../../../test/support/fakeApi.ts';
import { PausedError } from '../../api/client.ts';
import {
  agentsText,
  askParts,
  askTitle,
  followsTranscriptEnd,
  goToPage,
  type HomeRow,
  homeSections,
  homeTasks,
  keyboardOccludesPhone,
  lastWords,
  OFFLINE_GRACE_MS,
  openPage,
  type PageStack,
  phoneGate,
  phoneStateDot,
  rowLine,
  shortPath,
  stateWords,
  stepsText,
  turnStartedAt,
  watchSlow,
} from './logic.ts';
import { askForPush } from './push.ts';

const ses = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  repoId: 'r',
  worktreePath: '/r',
  provider: 'claude',
  backend: 'claude-native',
  title: id,
  state: 'idle',
  mode: 'ask',
  origin: 'user',
  depth: 0,
  autoDelegate: false,
  createdAt: '2026-12-16T10:00:00Z',
  updatedAt: '2026-12-16T10:00:00Z',
  ...over,
});
const perm = (sessionId: string, id = `p-${sessionId}`) =>
  ({ id, sessionId, kind: 'shell', title: 't', detail: {}, options: [] }) as unknown as PermissionRequest;

describe('phone logic', () => {
  it('shows a stopped session as idle unless it waits', () => {
    expect(phoneStateDot('stopped', false)).toBe('idle');
    expect(phoneStateDot('stopped', true)).toBe('wait');
    expect(phoneStateDot('running', false)).toBe('run');
  });

  it('shortens paths on both separators', () => {
    expect(shortPath('/home/me/app/src')).toBe('app/src');
    expect(shortPath('C:\\Users\\me\\app\\src\\')).toBe('app/src');
  });

  it('follows new transcript content only when the reader is near the end', () => {
    const scroll = { scrollHeight: 1400, clientHeight: 500, scrollTop: 900 };
    expect(followsTranscriptEnd(scroll)).toBe(true);
    expect(followsTranscriptEnd({ ...scroll, scrollTop: 877.5 })).toBe(true);
    expect(followsTranscriptEnd({ ...scroll, scrollTop: 875 })).toBe(false);
    expect(followsTranscriptEnd({ ...scroll, scrollHeight: 400, scrollTop: 0 })).toBe(true);
    expect(followsTranscriptEnd({ ...scroll, scrollHeight: 2000 }, 900, true)).toBe(true);
    expect(followsTranscriptEnd({ ...scroll, scrollTop: 600 }, 900, true)).toBe(false);
  });

  it('fits a keyboard-sized viewport reduction at normal scale', () => {
    expect(keyboardOccludesPhone(844, 510, 1, true, 844)).toBe(true);
    expect(keyboardOccludesPhone(844, 780, 1, true, 844)).toBe(false);
    expect(keyboardOccludesPhone(844, 510, 1.65, true, 844)).toBe(false);
  });

  it('does not pin the composer to a stale visual viewport after the input blurs', () => {
    expect(keyboardOccludesPhone(844, 694, 1, false, 844)).toBe(false);
  });

  it('recognises the keyboard when Chrome resizes both viewports', () => {
    expect(keyboardOccludesPhone(510, 510, 1, true, 844)).toBe(true);
  });
});

describe('phoneGate', () => {
  const base = { closeCode: undefined, hadToken: true, paired: true, seenOpen: true, slow: false };
  it('keeps the app mounted through a reconnect, so drafts survive', () => {
    expect(phoneGate({ ...base, conn: 'offline' })).toEqual({ main: true, page: null });
    expect(phoneGate({ ...base, conn: 'connecting', slow: true })).toEqual({ main: true, page: 'offline' });
  });
  it('keeps the app on screen when it was put away', () => {
    expect(phoneGate({ ...base, conn: 'paused' })).toEqual({ main: true, page: null });
  });
  it('shows no app before the first connection', () => {
    expect(phoneGate({ ...base, conn: 'connecting', seenOpen: false })).toEqual({
      main: false,
      page: 'connecting',
    });
  });
  it('tells a revoke from an unknown or rate limited token', () => {
    expect(phoneGate({ ...base, conn: 'unauthorized', closeCode: 4410 }).page).toBe('revoked');
    expect(phoneGate({ ...base, conn: 'unauthorized', closeCode: 4429 }).page).toBe('unknown');
  });
});

describe('watchSlow', () => {
  it('waits once for a reconnect, and again after the app was away', () => {
    vi.useFakeTimers();
    const api = new FakeApi();
    let slow = false;
    const off = watchSlow(api, (s) => {
      slow = s;
    });
    const after = (ms: number) => {
      vi.advanceTimersByTime(ms);
      return slow;
    };
    expect(after(OFFLINE_GRACE_MS - 1)).toBe(false);
    api.setState('offline');
    api.setState('connecting');
    expect(after(1)).toBe(true);
    api.setState('offline');
    expect(slow).toBe(true);
    api.setState('paused');
    expect(after(OFFLINE_GRACE_MS * 2)).toBe(false);
    api.setState('connecting');
    expect(after(OFFLINE_GRACE_MS - 1)).toBe(false);
    api.setState('open');
    expect(after(OFFLINE_GRACE_MS)).toBe(false);
    api.setState('offline');
    off();
    expect(after(OFFLINE_GRACE_MS)).toBe(false);
    vi.useRealTimers();
  });
});

describe('askForPush', () => {
  it('explains desktop approval after subscription', async () => {
    const messages: string[] = [];
    expect(
      await askForPush(
        async () => 'pending',
        (text) => messages.push(text),
      ),
    ).toBe(true);
    expect(messages[0]).toContain('desktop');
  });
  it('asks again only when the app was put away meanwhile', async () => {
    const toasts: string[] = [];
    const ask = (enable: Parameters<typeof askForPush>[0]) => askForPush(enable, (t) => toasts.push(t));
    expect(await ask(() => Promise.reject(new PausedError()))).toBe(false);
    expect(toasts).toEqual([]);
    expect(await ask(async () => 'on')).toBe(true);
    expect(await ask(async () => 'denied')).toBe(true);
    expect(await ask(() => Promise.reject(new Error('broken')))).toBe(true);
    expect(toasts).toEqual([expect.stringContaining('off'), 'broken']);
  });
});

describe('homeTasks', () => {
  const active = {
    repoId: 'r',
    task: { title: 'Release', completed: false, revision: 3, criteria: [], sessionIds: ['first', 'next'] },
  };
  const old = { ...active, task: { ...active.task, revision: 1 } };
  const elsewhere = { ...active, repoId: 'other' };

  it('keeps task pins separate from archived chats, even with no chats left', () => {
    for (const list of [[], [ses('first', { archived: true }), ses('unrelated')]]) {
      const tasks = homeTasks('r', list, [active, elsewhere], [old, elsewhere]);
      expect(tasks.active).toEqual([{ ...active, chatId: undefined }]);
      expect(tasks.archived).toEqual([old]);
    }
    const orphan = { ...active, task: { ...active.task, sessionIds: [] } };
    expect(homeTasks('r', [], [orphan], []).active).toEqual([{ ...orphan, chatId: undefined }]);
  });

  it('opens the latest linked live parent in a worktree and never opens a chat for an archived task', () => {
    const linked = { repoId: 'checkout', taskRepoId: 'r' };
    const chats = [ses('first', linked), ses('next', linked)];
    expect(homeTasks('checkout', chats, [active, elsewhere], [old])).toEqual({
      active: [{ ...active, chatId: 'next' }],
      archived: [old],
    });
    expect(
      homeTasks('checkout', [ses('first', linked), ses('next', { ...linked, archived: true })], [active], [])
        .active[0]?.chatId,
    ).toBe('first');
  });
});

describe('homeSections', () => {
  const ids = (rows: { s: SessionSummary }[]) => rows.map((r) => r.s.id);

  it('sorts sessions into working and finished, newest first, and puts archived ones away', () => {
    const h = homeSections(
      [
        ses('old', { updatedAt: '2026-12-16T09:00:00Z' }),
        ses('new'),
        ses('run', { state: 'running' }),
        ses('limit', { state: 'paused', updatedAt: '2026-12-16T09:00:00Z' }),
        ses('gone', { archived: true }),
      ],
      [],
      [],
    );
    expect(ids(h.finished)).toEqual(['new', 'old']);
    expect(ids(h.working)).toEqual(['run', 'limit']);
    expect(h.archived.map((s) => s.id)).toEqual(['gone']);
    expect(h.needs).toEqual([]);
  });

  it('counts what a session started on its row instead of listing it, and keeps it under Working', () => {
    const h = homeSections(
      [
        ses('p', { state: 'done' }),
        ses('kid', { parentId: 'p', origin: 'hub', state: 'running' }),
        ses('sub', { parentId: 'kid', origin: 'subagent', state: 'idle' }),
      ],
      [],
      [],
    );
    expect(ids(h.working)).toEqual(['p']);
    expect(h.working[0]?.agents).toEqual({ active: 1, total: 2, waiting: 0, paused: 0 });
    expect(h.finished).toEqual([]);
  });

  it("shows a request once: as a card, filed under the chat that answers a sub-agent's", () => {
    const h = homeSections(
      [
        ses('a', { state: 'waiting' }),
        ses('b', { state: 'running' }),
        ses('sub', { parentId: 'b', origin: 'subagent', state: 'waiting' }),
      ],
      [perm('a'), perm('sub'), perm('other-project')],
      [],
    );
    expect(h.asks.map((x) => [x.req.sessionId, x.session])).toEqual([
      ['a', 'a'],
      ['sub', 'b'],
    ]);
    expect(h.needs).toEqual([]);
    // b's agent still works on, so b keeps its row.
    expect(ids(h.working)).toEqual(['b']);
    expect(h.working[0]?.agents.waiting).toBe(1);
  });

  it('lists a session that waits without a request (a question in its terminal) under Needs you', () => {
    const h = homeSections([ses('a', { state: 'waiting' })], [], []);
    expect(ids(h.needs)).toEqual(['a']);
  });

  it('lists login-needed under Needs you and keeps its parent out of Finished', () => {
    const own = homeSections([ses('a', { state: 'login-needed' })], [], []);
    expect(ids(own.needs)).toEqual(['a']);
    expect(rowLine(ses('a', { state: 'login-needed' }))).toEqual({ text: 'Login needed', cls: 'need' });
    const child = homeSections(
      [ses('p'), ses('kid', { parentId: 'p', origin: 'hub', state: 'login-needed' })],
      [],
      [],
    );
    expect(ids(child.working)).toEqual(['p']);
    expect(child.working[0]?.agents.waiting).toBe(1);
    expect(agentsText(child.working[0]?.agents as HomeRow['agents'])).toBe('1 of 1 agent needs you');
  });

  it('leaves out the row of a session whose spawn request is a card', () => {
    const h = homeSections(
      [ses('a', { state: 'waiting' })],
      [],
      [{ id: 'r', parentSessionId: 'a' } as SpawnRequest],
    );
    expect([...h.needs, ...h.working, ...h.finished]).toEqual([]);
  });

  it('does not call a session finished while what it started is paused on a plan limit', () => {
    const list = [ses('p'), ses('kid', { parentId: 'p', origin: 'hub', state: 'paused' })];
    const h = homeSections(list, [], []);
    expect(ids(h.working)).toEqual(['p']);
    expect(h.finished).toEqual([]);
    expect(agentsText(h.working[0]?.agents as HomeRow['agents'])).toBe('1 of 1 agent paused');
    // With a request of its own it has a card, and keeps the row that shows the paused one.
    expect(ids(homeSections(list, [perm('p')], []).working)).toEqual(['p']);
  });

  it('lists a session whose parent was archived as its own', () => {
    const h = homeSections(
      [ses('p', { archived: true }), ses('kid', { parentId: 'p', origin: 'hub' })],
      [],
      [],
    );
    expect(ids(h.finished)).toEqual(['kid']);
  });
});

describe('texts', () => {
  it('names the agent instead of "Idle"', () => {
    expect(rowLine(ses('a', { model: 'opus', effort: 'high' })).text).toContain('high');
    expect(rowLine(ses('a', { state: 'running', statusLine: 'Bash(npm test)' })).text).toBe('npm test');
    expect(rowLine(ses('a', { state: 'error', statusLine: 'crashed' }))).toEqual({
      text: 'crashed',
      cls: 'bad',
    });
  });

  it('writes the state words as a sentence and leaves commands alone', () => {
    expect(stateWords('your turn')).toBe('Your turn');
    expect(stateWords('stopped · exit 1')).toBe('Stopped · exit 1');
    expect(stateWords('unarchived')).toBe('Your turn');
    expect(stateWords('npm test')).toBe('npm test');
  });

  it('counts the agents at work', () => {
    expect(agentsText({ active: 0, total: 3, waiting: 0, paused: 0 })).toBe('');
    expect(agentsText({ active: 1, total: 1, waiting: 0, paused: 0 })).toBe('1 of 1 agent working');
    expect(agentsText({ active: 2, total: 3, waiting: 0, paused: 0 })).toBe('2 of 3 agents working');
    expect(agentsText({ active: 2, total: 3, waiting: 1, paused: 0 })).toBe('1 of 3 agents needs you');
  });

  it('asks a question the buttons answer', () => {
    expect(askTitle({ kind: 'shell', detail: { command: 'ls' } })).toBe('Run this command?');
    expect(askTitle({ kind: 'edit', detail: { paths: ['a', 'b'] } })).toBe('Change these files?');
    expect(askTitle({ kind: 'other', detail: { tool: 'switch_mode' } })).toBe('Start working on this plan?');
  });

  it('says what a request is about once', () => {
    const parts = (title: string, detail: PermissionRequest['detail']) =>
      askParts({ kind: 'shell', title, detail });
    expect(parts('npm test', { command: 'npm test' })).toEqual({ why: '', what: 'npm test' });
    expect(parts('Run the tests', { command: 'npm test' })).toEqual({
      why: 'Run the tests',
      what: 'npm test',
    });
    expect(parts('Write a.ts', { paths: ['a.ts'] })).toEqual({ why: 'Write a.ts', what: '' });
    // The command is always shown in full.
    expect(parts('Run ls now', { command: 'ls' })).toEqual({ why: 'Run ls now', what: 'ls' });
  });

  it('puts finished steps in a sentence', () => {
    const call = (kind: string) => ({ kind, status: 'completed' }) as ToolCall;
    expect(stepsText([call('read'), call('read'), call('execute')])).toBe('Read 2 files, ran 1 command');
    expect(stepsText([call('edit'), call('delete'), call('search')])).toBe('Searched once, made 2 edits');
    expect(stepsText([call('hub')])).toBe('Used 1 other tool');
  });

  it("takes the first line of an agent's last reply", () => {
    const say = (text: string) => ({ kind: 'agent', id: text, at: '', text }) as ChatItem;
    expect(lastWords([say('first'), say('\n## **uPlot** is smallest\nMore.'), say(' ')])).toBe(
      'uPlot is smallest',
    );
    expect(lastWords([])).toBe('');
  });

  it('starts the clock at the last message the agent received', () => {
    const user = (at: string, o: object = {}) => ({ kind: 'user', id: at, at, text: '', ...o }) as ChatItem;
    const t = (m: number) => `2026-12-16T10:0${m}:00.000Z`;
    const items = [
      user(t(1)),
      user(t(2), { delivery: 'sent', sentAt: t(4) }),
      user(t(5), { delivery: 'queued' }),
    ];
    expect(turnStartedAt(items)).toBe(Date.parse(t(4)));
    expect(turnStartedAt([])).toBeUndefined();
  });
});

describe('pages', () => {
  const shown = (s: PageStack<string>) => s.all.slice(0, s.at + 1);
  const start: PageStack<string> = { all: ['home'], at: 0 };

  it('follows the browser back, forward and back again', () => {
    const deep = openPage(openPage(start, 'chat'), 'account');
    const back = goToPage(deep, 1);
    expect(shown(back)).toEqual(['home', 'chat']);
    const forward = goToPage(back, 2);
    expect(shown(forward)).toEqual(['home', 'chat', 'account']);
    expect(shown(goToPage(forward, 1))).toEqual(['home', 'chat']);
    expect(shown(goToPage(forward, 0))).toEqual(['home']);
  });

  it('drops the pages ahead when a new one opens, and keeps them when one is replaced', () => {
    const back = goToPage(openPage(openPage(start, 'a'), 'b'), 1);
    expect(openPage(back, 'c')).toEqual({ all: ['home', 'a', 'c'], at: 2 });
    expect(openPage(back, 'c', true)).toEqual({ all: ['home', 'c', 'b'], at: 1 });
  });

  it('stays put for an entry from before a reload', () => {
    expect(goToPage(start, 3)).toEqual(start);
  });
});
