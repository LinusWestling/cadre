import {
  type ChatItem,
  changedFilesTotals,
  type FileChange,
  type ModeMapping,
  type PermissionRequest,
  type SessionSummary,
  sessionChangedFiles,
  type ToolCall,
  type ToolStatus,
} from '@aieditor/shared';
import { describe, expect, it, vi } from 'vitest';
import { mentionedChatFiles } from './chatFiles.ts';
import {
  canRetrySend,
  chatFileParts,
  failedPrompt,
  groupFoldsOnSelect,
  groupFoldsOnToggle,
  groupOpen,
  isBusy,
  isQuestionRequest,
  limitCountdown,
  MODE_ORDER,
  MODES,
  noSends,
  type PendingSend,
  permissionActions,
  phoneAnswers,
  requestReason,
  resolveDraftMode,
  restoreDraft,
  SEND_TIMEOUT_MS,
  type SendAction,
  SendDeadlines,
  type SendState,
  sendReducer,
  sessionLimitAnswer,
  sessionLimitLabel,
  stateDot,
  toolCalls,
  toolMeta,
  treeOrder,
  worktreeLabel,
} from './logic.ts';

const ses = (id: string, createdAt: string, parentId?: string) =>
  ({ id, createdAt, ...(parentId ? { parentId } : {}) }) as SessionSummary;

const change = (path: string, a: number, d: number, extra: Partial<FileChange> = {}): FileChange => ({
  path,
  additions: a,
  deletions: d,
  revertible: true,
  ...extra,
});

const tool = (id: string, status: ToolStatus, changes: FileChange[] = [], kind = 'edit'): ToolCall =>
  ({
    id,
    sessionId: 's',
    kind,
    title: id,
    status,
    changes,
    startedAt: '2026-01-01T00:00:00Z',
  }) as ToolCall;

const item = (t: ToolCall): ChatItem => ({ kind: 'tool', id: t.id, toolCall: t }) as ChatItem;
const sys = (id: string, extra: Record<string, unknown>): ChatItem =>
  ({ kind: 'system', id, level: 'info', text: id, ...extra }) as ChatItem;
const user = (id: string, extra: Record<string, unknown> = {}): ChatItem =>
  ({ kind: 'user', id, text: `prompt ${id}`, ...extra }) as ChatItem;

describe('stateDot', () => {
  it('maps states and lets a pending permission win', () => {
    expect(stateDot('running')).toBe('run');
    expect(stateDot('starting')).toBe('run');
    expect(stateDot('stopped')).toBe('done');
    expect(stateDot('error')).toBe('err');
    expect(stateDot('login-needed')).toBe('wait');
    expect(isBusy('login-needed')).toBe(false);
    expect(stateDot('idle', true)).toBe('wait');
  });
});

describe('treeOrder', () => {
  it('orders roots by creation, children right after their parent; orphans are roots', () => {
    const list = [
      ses('c', '3', 'a'),
      ses('b', '2'),
      ses('a', '1'),
      ses('d', '4', 'c'),
      ses('o', '0', 'gone'),
    ];
    expect(treeOrder(list).map(({ s, depth }) => `${s.id}${depth}`)).toEqual(['o0', 'a0', 'c1', 'd2', 'b0']);
  });
});

describe('group folds', () => {
  const holding = (...ids: string[]) => new Set(ids);

  it('shows a group nobody touched by its default rule', () => {
    expect(groupOpen({}, 'petLocker', false)).toBe(false);
    expect(groupOpen({}, 'petLocker', true)).toBe(true);
    expect(groupOpen({ petLocker: { open: true, revealedFor: null } }, 'petLocker', false)).toBe(true);
  });

  it('opens a group once when a session inside it is selected from elsewhere', () => {
    const folds = groupFoldsOnSelect({}, holding('archived'), 'a');
    expect(folds.archived).toEqual({ open: true, revealedFor: 'a' });
    expect(groupOpen(folds, 'archived', false)).toBe(true);
  });

  it('reveals every manually closed ancestor for a repeat approval shortcut', () => {
    const path = holding('repo', 'parent', 'nested');
    const closed = Object.fromEntries(
      [...path, 'other'].map((id) => [id, { open: false, revealedFor: 'child' }]),
    );
    const opened = groupFoldsOnSelect(closed, path, 'child', 'always');
    expect([...path].map((id) => opened[id]?.open)).toEqual([true, true, true]);
    expect(opened.other?.open).toBe(false);
    const folded = groupFoldsOnToggle(opened, 'nested', true, path, 'child');
    expect(groupFoldsOnSelect(folded, path, 'child').nested?.open).toBe(false);
  });

  it('collapses on a click even while one of its sessions is selected, and stays collapsed', () => {
    const revealed = groupFoldsOnSelect({}, holding('petLocker'), 'a');
    const folded = groupFoldsOnToggle(revealed, 'petLocker', true, holding('petLocker'), 'a');
    expect(groupOpen(folded, 'petLocker', false)).toBe(false);
    // The same selection again (a re-render, a data refresh) must not reopen what the user closed.
    const again = groupFoldsOnSelect(folded, holding('petLocker'), 'a');
    expect(again).toBe(folded);
    expect(groupOpen(again, 'petLocker', false)).toBe(false);
    // And the next click opens it again.
    expect(
      groupOpen(groupFoldsOnToggle(again, 'petLocker', false, holding('petLocker'), 'a'), 'petLocker', false),
    ).toBe(true);
  });

  it('toggles a group that does not hold the selection', () => {
    const opened = groupFoldsOnToggle({}, 'petLocker', false, holding(), null);
    expect(opened.petLocker).toEqual({ open: true, revealedFor: null });
    expect(groupFoldsOnToggle(opened, 'petLocker', true, holding(), null).petLocker).toEqual({
      open: false,
      revealedFor: null,
    });
  });

  it('reveals once per newly selected session and forgets it when the selection leaves', () => {
    const folded = groupFoldsOnToggle(
      groupFoldsOnSelect({}, holding('petLocker'), 'a'),
      'petLocker',
      true,
      holding('petLocker'),
      'a',
    );
    // Another session of the same group, picked from elsewhere: revealed again, once.
    expect(groupOpen(groupFoldsOnSelect(folded, holding('petLocker'), 'b'), 'petLocker', false)).toBe(true);
    // Selection leaves the group, then comes back: revealed again.
    const away = groupFoldsOnSelect(folded, holding(), null);
    expect(away.petLocker).toEqual({ open: false, revealedFor: null });
    expect(groupOpen(groupFoldsOnSelect(away, holding('petLocker'), 'a'), 'petLocker', false)).toBe(true);
  });

  it('reveals every group the selection sits in (repository heading, parent row, finished fold)', () => {
    const folds = groupFoldsOnSelect({}, holding('petLocker', 'parent', 'fin'), 'kid');
    expect(groupOpen(folds, 'petLocker', false)).toBe(true);
    expect(groupOpen(folds, 'parent', false)).toBe(true);
    expect(groupOpen(folds, 'fin', false)).toBe(true);
  });

  it('returns the same object when nothing changes, so a re-render cannot reopen a group', () => {
    const folds = groupFoldsOnSelect({}, holding('petLocker'), 'a');
    expect(groupFoldsOnSelect(folds, holding('petLocker'), 'a')).toBe(folds);
    expect(groupFoldsOnSelect({}, holding(), null)).toEqual({});
  });
});

describe('MODES', () => {
  it('limits the Yolo description to tool approvals', () => {
    expect(MODES.yolo.desc).toContain('No tool approvals');
  });

  it('has one entry per mode in display order', () => {
    expect(MODE_ORDER).toEqual(Object.keys(MODES));
    expect(MODES.plan.short).toBe('Plan');
  });
});

it('falls back to Ask when the CLI cannot accept edits automatically', () => {
  expect(
    resolveDraftMode(null, undefined, 'accept-edits', [
      { mode: 'ask', native: 'default' },
      { mode: 'accept-edits', native: null },
    ]),
  ).toBe('ask');
});

describe('resolveDraftMode', () => {
  const modes: ModeMapping[] = [
    { mode: 'ask', native: 'default' },
    { mode: 'accept-edits', native: 'acceptEdits' },
    { mode: 'plan', native: null },
    { mode: 'yolo', native: 'bypassPermissions' },
  ];

  it('uses the remembered provider mode instead of the configured default', () => {
    expect(resolveDraftMode(null, 'yolo', 'accept-edits', modes)).toBe('yolo');
  });

  it('keeps an explicit pick ahead of the remembered and configured modes', () => {
    expect(resolveDraftMode('ask', 'yolo', 'accept-edits', modes)).toBe('ask');
  });

  it('falls back when the remembered or configured mode is unavailable', () => {
    expect(resolveDraftMode(null, 'plan', 'yolo', modes)).toBe('yolo');
    expect(resolveDraftMode(null, undefined, 'plan', modes)).toBe('accept-edits');
  });
});

describe('worktreeLabel', () => {
  it('names a worktree by everything after the .wt folder, on either separator', () => {
    expect(worktreeLabel('/r/app.wt/feat')).toBe('wt/feat');
    expect(worktreeLabel('C:\\r\\app.wt\\feat\\x')).toBe('wt/feat/x');
    expect(worktreeLabel('/r/app.wt/feat', '/r/app')).toBe('wt/feat');
  });
  it('calls the repository itself, or an unknown path without a repo, the main checkout', () => {
    expect(worktreeLabel('/r/app', '/r/app/')).toBe('main checkout');
    expect(worktreeLabel('C:\\r\\app', 'C:/r/app')).toBe('main checkout');
    expect(worktreeLabel('/r/app')).toBe('main checkout');
  });
  it('names another checkout of a known repo by its last segment', () => {
    expect(worktreeLabel('/elsewhere/feat', '/r/app')).toBe('wt/feat');
  });
});

describe('sessionChangedFiles', () => {
  it('counts only completed edits', () => {
    const files = sessionChangedFiles([
      tool('1', 'completed', [change('a.ts', 3, 1)]),
      tool('2', 'awaiting-permission', [change('b.ts', 5, 0)]),
      tool('3', 'pending', [change('c.ts', 5, 0)]),
      tool('4', 'failed', [change('d.ts', 5, 0)]),
      tool('5', 'running', [change('e.ts', 5, 0)]),
      tool('6', 'completed', [change('a.ts', 2, 2)]),
    ]);
    expect(files).toEqual([{ path: 'a.ts', additions: 5, deletions: 3, added: false, reverted: false }]);
  });
  it('keeps a fully reverted file with zero lines, and marks new files', () => {
    const files = sessionChangedFiles([
      tool('1', 'completed', [change('a.ts', 3, 1, { reverted: true, revertible: false, patch: 'x' })]),
      tool('2', 'completed', [change('n.ts', 4, 0, { patch: '--- /dev/null\n+++ b/n.ts\n' })]),
      tool('3', 'completed', [change('m.ts', 1, 0, { reverted: true }), change('m.ts', 2, 0)]),
    ]);
    expect(files).toEqual([
      { path: 'a.ts', additions: 0, deletions: 0, added: false, reverted: true },
      { path: 'n.ts', additions: 4, deletions: 0, added: true, reverted: false },
      { path: 'm.ts', additions: 2, deletions: 0, added: false, reverted: false },
    ]);
  });
  it('does not take a non-revertible change with a patch for a reverted one', () => {
    const files = sessionChangedFiles([
      tool('1', 'completed', [change('/out/a.ts', 2, 0, { revertible: false, patch: 'p' })]),
    ]);
    expect(files[0]?.reverted).toBe(false);
    expect(files[0]?.additions).toBe(2);
  });
  it('skips zero-line changes and totals the live files for the pill', () => {
    const files = sessionChangedFiles([
      tool('1', 'completed', [change('z.ts', 0, 0), change('a.ts', 3, 1)]),
      tool('2', 'completed', [change('r.ts', 9, 9, { reverted: true })]),
    ]);
    expect(changedFilesTotals(files)).toEqual({ n: 1, a: 3, d: 1, paths: ['a.ts'] });
  });
  it('reads tool calls out of a transcript', () => {
    const t = tool('1', 'completed', [change('a.ts', 1, 0)]);
    expect(toolCalls([user('u'), item(t)])).toEqual([t]);
  });
});

describe('failedPrompt', () => {
  it('offers the undelivered prompt again', () => {
    const items = [user('u1'), sys('e', { code: 'prompt-not-sent', level: 'error', text: 'gate closed' })];
    expect(failedPrompt(items)).toEqual({ id: 'e', text: 'gate closed', prompt: 'prompt u1' });
  });
  it('does not offer a not-sent or image prompt again', () => {
    const err = sys('e', { code: 'prompt-not-sent', level: 'error', text: 'x' });
    expect(failedPrompt([user('u', { delivery: 'not-sent' }), err])).toEqual({ id: 'e', text: 'x' });
    expect(failedPrompt([user('u', { images: [{}] }), err])).toEqual({ id: 'e', text: 'x' });
  });
  it('shows the latest error since the last prompt, and nothing before it', () => {
    const err = (id: string) => sys(id, { level: 'error' });
    expect(failedPrompt([user('u'), err('e1'), sys('i', {}), err('e2')])).toEqual({ id: 'e2', text: 'e2' });
    expect(failedPrompt([err('old'), user('u')])).toBeNull();
  });
});

describe('toolMeta', () => {
  it('gives label, icon, summed lines and a short status', () => {
    const t = tool('1', 'awaiting-permission', [change('a', 2, 1), change('b', 3, 0)], 'execute');
    expect(toolMeta(t)).toEqual({
      kind: 'execute',
      label: 'shell',
      icon: 'term',
      add: 5,
      del: 1,
      statusText: 'needs you',
    });
    expect(toolMeta(tool('2', 'failed', [], 'weird'))).toMatchObject({ kind: 'other', label: 'tool' });
    expect(toolMeta(tool('3', 'completed')).statusText).toBe('');
  });
});

describe('limitCountdown', () => {
  it('counts down to the reset, without an hours field under an hour', () => {
    const now = Date.parse('2026-01-01T10:00:00Z');
    expect(limitCountdown('2026-01-01T10:42:10Z', now)).toBe('42:10');
    expect(limitCountdown('2026-01-01T11:42:10Z', now)).toBe('01:42:10');
    expect(limitCountdown('2026-01-01T09:00:00Z', now)).toBe('00:00');
    expect(limitCountdown(undefined, now)).toBeNull();
  });
});

describe('phoneAnswers', () => {
  const opt = (kind: string, label = kind) => ({ id: kind, kind, label });
  const split = (options: ReturnType<typeof opt>[], tool?: string) => {
    const r = phoneAnswers(
      permissionActions({ options, detail: tool ? { tool } : {} } as unknown as PermissionRequest).actions,
    );
    return [r.pair.map((a) => a.optionId), r.rest.map((a) => a.optionId)];
  };

  it('puts Deny and Allow once side by side, the rest below', () => {
    expect(split([opt('allow_once'), opt('allow_always'), opt('reject_once')])).toEqual([
      ['reject_once', 'allow_once'],
      ['allow_always'],
    ]);
  });

  it('keeps one column when one of the two is missing, and for the sentences of a plan', () => {
    expect(split([opt('allow_always'), opt('reject_once')])).toEqual([[], ['allow_always', 'reject_once']]);
    expect(split([opt('allow_once'), opt('reject_once')], 'switch_mode')).toEqual([
      [],
      ['allow_once', 'reject_once'],
    ]);
  });
});

describe('permissionActions', () => {
  const opt = (kind: string, label = kind) => ({ id: kind, kind, label });
  const req = (options: ReturnType<typeof opt>[], detail: PermissionRequest['detail'] = {}) =>
    ({ id: 'r', kind: 'shell', title: 't', options, detail }) as unknown as PermissionRequest;
  const view = (r: PermissionRequest) =>
    permissionActions(r).actions.map((a) => `${a.side}:${a.label}${a.primary ? '*' : ''}${a.key ?? ''}`);

  it('orders allow once, allow this session, other options, then deny, with the command in the label', () => {
    const r = req(
      [opt('reject_always', 'Never'), opt('reject_once'), opt('allow_always'), opt('allow_once')],
      { command: 'npm run build --watch' },
    );
    expect(view(r)).toEqual([
      'allow:Allow once*⌘⏎',
      'allow:Allow “npm run” this session',
      'allow:Never',
      'deny:Deny⌘⌫',
    ]);
    expect(permissionActions(r)).toMatchObject({
      plan: false,
      allowKey: 'allow_once',
      denyKey: 'reject_once',
    });
  });

  it('falls back to reject_always for Deny and to the option label without a command', () => {
    const r = req([opt('allow_always', 'Always allow'), opt('reject_always')]);
    expect(view(r)).toEqual(['allow:Always allow', 'deny:Deny⌘⌫']);
    expect(permissionActions(r).actions.at(-1)?.denyOnce).toBe(true);
  });

  it('keeps the CLI wording for plan approval, yes options first and no options quiet', () => {
    const r = req(
      [
        opt('allow_always', 'Yes, and auto-accept edits'),
        opt('allow_once', 'Yes, and manually approve edits'),
        opt('reject_once', 'No, keep planning'),
      ],
      { tool: 'switch_mode' },
    );
    const { plan, actions } = permissionActions(r);
    expect(plan).toBe(true);
    expect(view(r)).toEqual([
      'allow:Yes, and auto-accept edits*⌘⏎',
      'allow:Yes, and manually approve edits',
      'deny:No, keep planning',
    ]);
    expect(actions.at(-1)?.quiet).toBe(true);
  });
});

describe('chat file references', () => {
  it('finds bare absolute, home and file URL references without the surrounding punctuation', () => {
    expect(
      chatFileParts('See (/Users/me/screen.png), "~/My Reports/one.pdf", and file:///tmp/a%20b.mov.'),
    ).toEqual([
      { text: 'See (' },
      { path: '/Users/me/screen.png', text: '/Users/me/screen.png' },
      { text: '), "' },
      { path: '~/My Reports/one.pdf', text: '~/My Reports/one.pdf' },
      { text: '", and ' },
      { path: '/tmp/a b.mov', text: 'file:///tmp/a%20b.mov' },
      { text: '.' },
    ]);
  });

  it('shares Markdown destination parsing with the server, including references and paths with spaces', () => {
    expect(
      mentionedChatFiles(
        [
          '**Saved** /tmp/screen_shot.png and `/tmp/Another Report.pdf`.',
          '- [report](./docs/report.pdf), ![screen](<images/new shot.png>), and [details][report].',
          '',
          '[report]: file://localhost/tmp/a%23b.pdf',
        ].join('\n'),
      ),
    ).toEqual([
      '/tmp/screen_shot.png',
      '/tmp/Another Report.pdf',
      './docs/report.pdf',
      'images/new shot.png',
      '/tmp/a#b.pdf',
    ]);
  });

  it('does not interpret URLs, link labels, code blocks or fragment-only links as paths', () => {
    expect(
      mentionedChatFiles(
        [
          'https://example.com/tmp/a.png [/tmp/b.png](https://example.com) [ref](#intro)',
          '[remote](file://somewhere/tmp/a.png) [network](//example.com/docs)',
          '',
          '```sh',
          '/tmp/not-a-reference.pdf',
          '```',
        ].join('\n'),
      ),
    ).toEqual([]);
  });
});

describe('sendReducer', () => {
  const send = (id: string, text: string, at = '2026-01-01T00:00:00Z'): PendingSend => ({ id, text, at });
  const landed = (id: string, text: string): ChatItem =>
    ({ kind: 'user', id, at: '2026-01-01T00:00:01Z', text, source: 'desktop' }) as ChatItem;
  const run = (state: SendState, ...actions: SendAction[]): SendState => actions.reduce(sendReducer, state);
  const texts = (l: Array<{ text: string }>) => l.map((x) => x.text);

  it('shows a sent message as pending at once', () => {
    const s = run(noSends, { type: 'send', send: send('pending:1', 'hello'), items: [] });
    expect(s.pending).toEqual([send('pending:1', 'hello')]);
    expect(s.failed).toEqual([]);
  });

  it('replaces the pending item when the transcript confirms it: one message, nothing failed', () => {
    const s = run(
      noSends,
      { type: 'send', send: send('pending:1', 'hello'), items: [] },
      { type: 'items', items: [landed('u1', 'hello')] },
    );
    expect(s.pending).toEqual([]);
    expect(s.failed).toEqual([]);
  });

  it('requires matching attachments and sender to confirm a message', () => {
    const message = {
      ...send('1', 'look'),
      source: 'device' as const,
      images: [{ mimeType: 'image/png' as const, data: 'abc' }],
    };
    const pending = run(noSends, { type: 'send', send: message, items: [] });
    const text = {
      ...landed('other', 'look'),
      kind: 'user' as const,
      source: 'device' as const,
      text: 'look',
    };
    const photo = { id: 'photo', mimeType: 'image/png' as const, name: 'photo' };
    const waiting = run(pending, {
      type: 'items',
      items: [text, { ...text, id: 'desktop', source: 'desktop', images: [photo] }],
    });
    expect(waiting.pending).toEqual([message]);
    expect(
      run(waiting, { type: 'items', items: [{ ...text, id: 'match', images: [photo] }] }).pending,
    ).toEqual([]);
  });

  it('offers Retry for refused or locally held sends and keeps uncertain delivery visible', () => {
    const message = send('1', 'hello');
    expect(canRetrySend({ ...message, reason: 'timeout' })).toBe(false);
    expect(canRetrySend({ ...message, reason: 'offline' })).toBe(false);
    expect(canRetrySend({ ...message, reason: 'error' })).toBe(true);
    expect(canRetrySend({ ...message, held: true, reason: 'offline' })).toBe(true);
  });

  it('fails on an RPC error: the pending item goes, its text is what comes back', () => {
    const s = run(
      noSends,
      { type: 'send', send: send('pending:1', 'hello'), items: [] },
      { type: 'failed', id: 'pending:1', reason: 'error' },
    );
    expect(s.pending).toEqual([]);
    expect(s.failed).toEqual([{ ...send('pending:1', 'hello'), reason: 'error' }]);
  });

  it('fails the same way when nothing confirms the send in time', () => {
    const s = run(
      noSends,
      { type: 'send', send: send('pending:1', 'hello'), items: [] },
      { type: 'failed', id: 'pending:1', reason: 'timeout' },
    );
    expect(s.pending).toEqual([]);
    expect(s.failed).toEqual([{ ...send('pending:1', 'hello'), reason: 'timeout' }]);
  });

  it('ignores an RPC error that arrives after the transcript already confirmed the send', () => {
    const s = run(
      noSends,
      { type: 'send', send: send('pending:1', 'hello'), items: [] },
      { type: 'items', items: [landed('u1', 'hello')] },
      { type: 'failed', id: 'pending:1', reason: 'error' },
      { type: 'failed', id: 'pending:1', reason: 'timeout' },
    );
    expect(s.pending).toEqual([]);
    expect(s.failed).toEqual([]);
  });

  it('does not confirm an identical prompt from another window', () => {
    const pending = { ...send('pending:1', 'again'), clientSendId: 'a'.repeat(32) };
    const item = {
      ...landed('u1', 'again'),
      kind: 'user' as const,
      source: 'desktop' as const,
      text: 'again',
      clientSendId: 'b'.repeat(32),
    };
    const waiting = run(
      noSends,
      { type: 'send', send: pending, items: [] },
      { type: 'items', items: [item] },
    );
    expect(waiting.pending).toEqual([pending]);
    expect(
      run(waiting, { type: 'items', items: [{ ...item, id: 'u2', clientSendId: pending.clientSendId }] })
        .pending,
    ).toEqual([]);
  });

  it('confirms two quick sends one by one, the same text included', () => {
    const both = run(
      noSends,
      { type: 'send', send: send('pending:1', 'again'), items: [] },
      { type: 'send', send: send('pending:2', 'again'), items: [] },
      { type: 'items', items: [landed('u1', 'again')] },
    );
    expect(texts(both.pending)).toEqual(['again']);
    expect(both.pending[0]?.id).toBe('pending:2');
    const done = run(both, { type: 'items', items: [landed('u1', 'again'), landed('u2', 'again')] });
    expect(done.pending).toEqual([]);
    expect(done.failed).toEqual([]);
  });

  it('fails everything in flight when the socket drops', () => {
    const s = run(
      noSends,
      { type: 'send', send: send('pending:1', 'one'), items: [] },
      { type: 'send', send: send('pending:2', 'two'), items: [] },
      { type: 'offline' },
    );
    expect(s.pending).toEqual([]);
    expect(s.failed.map((f) => `${f.text}:${f.reason}`)).toEqual(['one:offline', 'two:offline']);
  });

  it('never confirms a send with a message that was already in the transcript', () => {
    const old = [landed('u0', 'hello')];
    const s = run(
      noSends,
      { type: 'items', items: old },
      { type: 'send', send: send('pending:1', 'hello'), items: old },
      { type: 'items', items: old },
    );
    expect(texts(s.pending)).toEqual(['hello']);
  });

  it('does not take a missed message with the same text for a send that has not gone out', () => {
    const held = { ...send('pending:1', 'continue'), held: true };
    const missed = [landed('u1', 'continue')];
    const waiting = run(noSends, { type: 'send', send: held, items: [] }, { type: 'items', items: missed });
    expect(texts(waiting.pending)).toEqual(['continue']);
    const failed = run(waiting, { type: 'offline' }, { type: 'items', items: [landed('u2', 'continue')] });
    expect(texts(failed.failed)).toEqual(['continue']);

    const out = run(
      noSends,
      { type: 'send', send: held, items: [] },
      { type: 'release', id: 'pending:1', items: missed },
      { type: 'items', items: missed },
    );
    expect(texts(out.pending)).toEqual(['continue']);
    expect(run(out, { type: 'items', items: [...missed, landed('u2', 'continue')] }).pending).toEqual([]);
  });

  it('takes the error away when a failed send lands after all', () => {
    const s = run(
      noSends,
      { type: 'send', send: send('pending:1', 'hello'), items: [] },
      { type: 'failed', id: 'pending:1', reason: 'timeout' },
      { type: 'items', items: [landed('u1', 'hello')] },
    );
    expect(s.pending).toEqual([]);
    expect(s.failed).toEqual([]);
  });

  it('drops a failed send when it is dismissed or sent again', () => {
    const failedOnce = run(
      noSends,
      { type: 'send', send: send('pending:1', 'hello'), items: [] },
      { type: 'failed', id: 'pending:1', reason: 'error' },
    );
    expect(run(failedOnce, { type: 'dismiss', id: 'pending:1' }).failed).toEqual([]);
    expect(run(failedOnce, { type: 'dismiss', id: 'nope' })).toBe(failedOnce);
  });

  it('leaves a state with nothing to change alone', () => {
    const s = run(noSends, { type: 'send', send: send('pending:1', 'hello'), items: [] });
    expect(run(s, { type: 'items', items: [] })).toBe(s);
    expect(run(s, { type: 'offline' })).not.toBe(s);
    expect(run(noSends, { type: 'offline' })).toBe(noSends);
    expect(run(noSends, { type: 'failed', id: 'pending:9', reason: 'error' })).toBe(noSends);
  });
});

describe('SendDeadlines', () => {
  it('gives a send its full time from when it goes out, and again after an absence', () => {
    vi.useFakeTimers();
    let here = true;
    const expired: string[] = [];
    const d = new SendDeadlines(
      () => here,
      (id) => expired.push(id),
    );
    const p = (id: string, held = false): PendingSend => ({ id, text: id, at: '', held });
    d.sync([p('held', true), p('settled')]);
    vi.advanceTimersByTime(SEND_TIMEOUT_MS - 1);
    // Back on line: a held send still has no deadline.
    d.restart();
    d.sync([p('held', true)]);
    vi.advanceTimersByTime(SEND_TIMEOUT_MS * 2);
    expect(expired).toEqual([]);
    d.sync([p('held')]);
    vi.advanceTimersByTime(SEND_TIMEOUT_MS - 1);
    here = false;
    vi.advanceTimersByTime(1);
    expect(expired).toEqual([]);
    here = true;
    vi.advanceTimersByTime(SEND_TIMEOUT_MS);
    expect(expired).toEqual(['held']);
    d.sync([p('held')]);
    d.sync([]);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});

describe('restoreDraft', () => {
  it('puts the message back into an empty box', () => {
    expect(restoreDraft('', 'hello')).toBe('hello');
    expect(restoreDraft('   ', 'hello')).toBe('hello');
  });

  it('keeps what was typed meanwhile and adds the message below it', () => {
    expect(restoreDraft('mine', 'hello')).toBe('mine\nhello');
  });

  it('does not repeat a message that is already in the box', () => {
    expect(restoreDraft('hello', 'hello')).toBe('hello');
  });
});

describe('session limit questions', () => {
  it('accepts whole values from the current cap through 20', () => {
    expect(sessionLimitAnswer('6', 6)).toBe(6);
    expect(sessionLimitAnswer('20', 6)).toBe(20);
    for (const draft of ['', ' ', '5', '7.5', '21', 'Infinity']) {
      expect(sessionLimitAnswer(draft, 6)).toBeUndefined();
    }
  });

  it('uses the question UI and names each cap', () => {
    expect(isQuestionRequest({ limitRaise: { limit: 'perParent' } } as PermissionRequest)).toBe(true);
    expect(isQuestionRequest({ kind: 'edit' } as PermissionRequest)).toBe(false);
    expect(sessionLimitLabel('perParent')).toBe('At once');
    expect(sessionLimitLabel('provider:codex')).toBe('Codex sessions');
    expect(sessionLimitLabel('globalSubagents')).toBe('Active sub-agents');
    expect(sessionLimitLabel('tree')).toBe('Session tree');
  });
});

describe('requestReason', () => {
  const ask = (title: string) => requestReason({ title, detail: { command: 'npm test' } });
  it('keeps what the agent says about the command', () => {
    expect(ask('Run the unit tests')).toBe('Run the unit tests');
  });
  it('drops a title that only repeats the command or the question', () => {
    expect(ask('npm test')).toBe('');
    expect(ask('Allow this command?')).toBe('');
  });
});
