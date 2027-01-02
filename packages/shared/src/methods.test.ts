/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import { METHODS } from './methods.ts';

const tables = import.meta.glob<Record<string, object>>(
  ['./methods/*.ts', '!./methods/def.ts', '!./methods/schemas.ts'],
  { eager: true },
);

describe('METHODS', () => {
  const names = Object.values(tables).flatMap((m) => Object.values(m).flatMap((t) => Object.keys(t)));

  it('declares every method in exactly one domain table', () => {
    const duplicates = names.filter((n, i) => names.indexOf(n) !== i);
    expect(duplicates).toEqual([]);
  });

  it('composes all of them', () => {
    expect(Object.keys(METHODS).sort()).toEqual([...names].sort());
    expect(names).toHaveLength(176);
  });
});

describe('method param bounds', () => {
  const ok = (m: keyof typeof METHODS, p: unknown) => METHODS[m].params.safeParse(p).success;
  const repoId = 'r1';

  it('bounds Connect cursors and accepts only session IDs for checkout selection', () => {
    expect(ok('session.listPage', {})).toBe(true);
    expect(ok('session.listPage', { after: 'a'.repeat(129) })).toBe(false);
    expect(ok('git.status', { repoId, sessionId: 's' })).toBe(true);
    expect(ok('git.trackedDiff', { repoId, sessionId: 's', path: 'a', staged: false })).toBe(true);
    expect(ok('git.status', { repoId, worktreePath: '/private' })).toBe(false);
    expect(ok('session.prompt', { sessionId: 's', text: 'a', clientSendId: 'a'.repeat(32) })).toBe(true);
    expect(ok('session.prompt', { sessionId: 's', text: 'a', clientSendId: 'short' })).toBe(false);
  });

  it('restricts type paths to a desktop review revision or the working tree', () => {
    expect(METHODS['git.reviewTypePaths'].access).toBe('desktop');
    for (const revision of ['worktree', 'index', { base: 'main' }])
      expect(ok('git.reviewTypePaths', { repoId, path: 'src/Page.kt', revision })).toBe(true);
    expect(ok('git.reviewTypePaths', { repoId, path: 'src/Page.kt', revision: 'HEAD^' })).toBe(false);
  });

  it('accepts a single desktop review source, never a free-form revision expression', () => {
    const read = (revision: unknown) => ok('git.reviewSource', { repoId, path: 'src/a.ts', revision });
    expect(METHODS['git.reviewSource'].access).toBe('desktop');
    for (const source of [
      'index',
      'conflict-base',
      { commit: 'a'.repeat(40) },
      { commit: 'b'.repeat(64) },
      { base: 'main' },
      { stash: 0, parent: true },
    ])
      expect(read(source)).toBe(true);
    for (const source of [
      'HEAD^',
      '-p',
      { commit: 'main' },
      { base: '--help' },
      { base: 'main', stash: 0 },
      { stash: -1, parent: false },
    ])
      expect(read(source)).toBe(false);
  });

  it('lets devices list all tasks and address a single repository task version', () => {
    expect(METHODS['session.listTasks'].access).toBe('device');
    expect(ok('session.listTasks', {})).toBe(true);
    expect(ok('session.listTasks', { repoId })).toBe(false);
    for (const name of ['session.archiveTask', 'session.restoreTask'] as const) {
      expect(METHODS[name].access).toBe('device');
      expect(ok(name, { repoId, revision: 1 })).toBe(true);
      for (const patch of [{ repoId: '' }, { revision: 0 }, { revision: 1.5 }, { sessionId: 's' }])
        expect(ok(name, { repoId, revision: 1, ...patch })).toBe(false);
    }
  });

  it('requires an explicit selection and confirmation to delete archived tasks', () => {
    const name = 'session.deleteArchivedTasks';
    const tasks = [{ repoId, revision: 1 }];
    expect(ok(name, { tasks, confirm: true })).toBe(true);
    for (const input of [
      { tasks },
      { tasks, confirm: false },
      { tasks: [], confirm: true },
      { tasks: [{ repoId, revision: 0 }], confirm: true },
    ])
      expect(ok(name, input)).toBe(false);
  });

  it('requires explicit trust and confirmation for desktop task actions', () => {
    for (const name of ['git.task', 'git.taskChecks', 'git.pullRequest', 'git.createPullRequest'] as const) {
      expect(METHODS[name].access).toBe('desktop');
    }
    const revision = 'a'.repeat(64);
    const checks = { repoId, revision, action: 'enable' };
    expect(ok('git.taskChecks', checks)).toBe(false);
    expect(ok('git.taskChecks', { ...checks, trust: true })).toBe(true);
    expect(ok('git.taskChecks', { ...checks, trust: true, command: 'anything' })).toBe(false);
    const pr = {
      repoId,
      revision,
      branch: 'feat/x',
      base: 'main',
      github: 'owner/repo',
      title: 'X',
      body: '',
    };
    expect(ok('git.createPullRequest', pr)).toBe(false);
    expect(ok('git.createPullRequest', { ...pr, confirm: true })).toBe(true);
    expect(ok('git.createPullRequest', { ...pr, confirm: true, base: '--help' })).toBe(false);
  });

  it('validates merge-back guards and keeps ordinary commits and merges available', () => {
    const commit = { repoId, message: 'Reviewed' };
    const guarded = { ...commit, stageAllAtRevision: 'a'.repeat(64) };
    expect(ok('git.commit', commit)).toBe(true);
    expect(ok('git.commit', guarded)).toBe(true);
    expect(ok('git.commit', { ...guarded, amend: true })).toBe(false);
    expect(ok('git.commit', { ...commit, stageAllAtRevision: 'stale' })).toBe(false);
    const merge = { repoId, ref: 'task' };
    expect(ok('git.merge', merge)).toBe(true);
    expect(ok('git.merge', { ...merge, expectedBranch: 'main' })).toBe(true);
    expect(ok('git.merge', { ...merge, expectedBranch: '--abort' })).toBe(false);
  });

  it('allows one bounded Claude dialog action on a device while keeping terminals private', () => {
    const name = 'native.answer';
    const base = { sessionId: 's', dialogId: '950e7ba6-9baf-4f2e-a6da-a380e3cb4ce4' };
    expect(METHODS[name].access).toBe('device');
    expect(METHODS['terminal.write'].access).toBe('desktop');
    for (const action of [{ option: 1 }, { key: 'enter' }, { text: 'Åland' }, { discardReturnedDraft: true }])
      expect(ok(name, { ...base, action })).toBe(true);
    for (const action of [
      { option: 0 },
      { key: 'ctrl-c' },
      { key: 'enter', option: 1 },
      { discardReturnedDraft: false },
      { discardReturnedDraft: true, option: 1 },
      { data: 'y' },
      ...['', 'a\rb', 'a\nb', '\x1b[A', '\x9b', ' !ls', '/help', 'x'.repeat(2001)].map((text) => ({ text })),
    ])
      expect(ok(name, { ...base, action })).toBe(false);
    expect(ok(name, { ...base, terminalId: 'x', action: { key: 'enter' } })).toBe(false);
  });

  it('caps terminal.resize like terminal.open', () => {
    expect(ok('terminal.resize', { terminalId: 't', cols: 1000, rows: 500 })).toBe(true);
    expect(ok('terminal.resize', { terminalId: 't', cols: 1001, rows: 24 })).toBe(false);
    expect(ok('terminal.resize', { terminalId: 't', cols: 80, rows: 501 })).toBe(false);
  });

  it('limits preview takeover to a specific desktop request and bounds discovery scopes', () => {
    expect(METHODS['devserver.takeOver'].access).toBe('desktop');
    expect(ok('devserver.takeOver', { repoId })).toBe(false);
    expect(ok('devserver.takeOver', { repoId, requestId: 'old' })).toBe(false);
    expect(ok('devserver.takeOver', { repoId, requestId: crypto.randomUUID() })).toBe(true);
    for (const scope of ['known', 'managed', 'external'])
      expect(ok('devserver.state', { repoId, scope })).toBe(true);
    expect(ok('devserver.state', { repoId, scope: 'elsewhere' })).toBe(false);
  });

  it('requires a positive integer devserver.logs tail', () => {
    expect(ok('devserver.logs', { repoId, configId: 'c', tail: 1 })).toBe(true);
    expect(ok('devserver.logs', { repoId, configId: 'c', tail: 0 })).toBe(false);
    expect(ok('devserver.logs', { repoId, configId: 'c', tail: -5 })).toBe(false);
  });

  it('limits devserver.saveConfigs size', () => {
    const cfg = (i: number) => ({ id: `c${i}`, name: 'n', command: 'npm run dev', port: 3000 });
    expect(
      ok('devserver.saveConfigs', { repoId, configs: Array.from({ length: 50 }, (_, i) => cfg(i)) }),
    ).toBe(true);
    expect(
      ok('devserver.saveConfigs', { repoId, configs: Array.from({ length: 51 }, (_, i) => cfg(i)) }),
    ).toBe(false);
    expect(
      ok('devserver.saveConfigs', { repoId, configs: [{ ...cfg(0), env: { K: 'x'.repeat(8193) } }] }),
    ).toBe(false);
    expect(
      ok('devserver.saveConfigs', { repoId, configs: [{ ...cfg(0), env: { ['K'.repeat(257)]: 'v' } }] }),
    ).toBe(false);
  });
});

it('still starts a chat for a window that sends the old choice of integrations', () => {
  const request = { repoId: 'r', provider: 'claude', worktree: 'main' };
  const old = { ...request, connectorScope: { automation: false, names: ['sentry'] } };
  expect(METHODS['session.create'].params.safeParse(old).success).toBe(true);
  expect(METHODS['session.create'].params.safeParse({ ...request, other: 1 }).success).toBe(false);
});
