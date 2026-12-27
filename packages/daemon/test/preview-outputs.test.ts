import { mkdir, realpath, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PreviewItem, SessionSummary, ToolCall } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { registerPreview } from '../src/modules/preview/index.ts';
import { registerRepos } from '../src/modules/repos/index.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { newRepo } from './support/git.ts';
import { tempDir } from './support/tmp.ts';

describe('agent outputs', () => {
  it("credits a relative path to the writing session's repo, not the most recently opened one", async () => {
    const a = await newRepo({ 'a.txt': 'a\n' });
    const b = await newRepo({ 'b.txt': 'b\n' });
    const { ctx, router, bus, sessions, call } = await testContext();
    registerRepos(router, ctx);
    registerPreview(router, ctx);

    const ra = ((await call('repo.open', { path: a.dir })) as { result: { id: string } }).result;
    // B is opened last, so it is the "most recent" repo; the session runs in A.
    const rb = ((await call('repo.open', { path: b.dir })) as { result: { id: string } }).result;
    const root = await realpath(a.dir);
    sessions.sessions.set('s1', {
      summary: { id: 's1', repoId: ra.id, worktreePath: root } as SessionSummary,
      items: [],
    });
    await writeFile(path.join(root, 'shot.png'), 'png');

    const seen = new Promise<PreviewItem>((res) =>
      bus.onAny((t, it) => t === 'preview.output' && res(it as PreviewItem)),
    );
    bus.emit('toolcall.updated', {
      id: 't1',
      sessionId: 's1',
      kind: 'edit',
      title: 'Write(shot.png)',
      status: 'completed',
      changes: [{ path: 'shot.png', additions: 1, deletions: 0, revertible: false }],
      startedAt: new Date().toISOString(),
    } satisfies ToolCall);
    expect(await seen).toMatchObject({ repoId: ra.id, path: 'shot.png', origin: 'agent-output' });

    const listA = (await call('preview.list', { repoId: ra.id })) as { result: PreviewItem[] };
    expect(listA.result.find((i) => i.path === 'shot.png')).toMatchObject({
      origin: 'agent-output',
      sessionId: 's1',
    });
    // A same-length manual rewrite keeps credit and feed order, but invalidates a cached excerpt.
    const original = listA.result.find((i) => i.path === 'shot.png');
    const changedAt = new Date('2024-01-05T00:00:00Z');
    await writeFile(path.join(root, 'shot.png'), 'new');
    await utimes(path.join(root, 'shot.png'), changedAt, changedAt);
    const fresh = (await call('preview.list', { repoId: ra.id })) as { result: PreviewItem[] };
    expect(fresh.result.find((i) => i.path === 'shot.png')).toMatchObject({
      size: 3,
      mtimeMs: original?.mtimeMs,
      fileMtimeMs: changedAt.getTime(),
    });
    const listB = (await call('preview.list', { repoId: rb.id })) as { result: PreviewItem[] };
    expect(listB.result.some((i) => i.origin === 'agent-output')).toBe(false);
  });
});

it('records command output under its linked worktree id and skips clean, restored, old and build files', async () => {
  const repo = await newRepo({
    'clean.md': 'same\n',
    'edited.md': 'old\n',
    'restored.md': 'original\n',
    '.gitignore': 'exports/\n',
  });
  const dir = await realpath(await tempDir());
  repo.git('worktree', 'add', '-qb', 'agent-output-test', dir);
  const { ctx, router, bus, sessions, repos, events, call } = await testContext();
  registerPreview(router, ctx);
  const root = await repos.open(repo.dir);
  const checkout = await repos.track(dir);
  sessions.sessions.set('s1', {
    summary: { id: 's1', repoId: root.id, worktreePath: dir } as SessionSummary,
    items: [],
  });
  await writeFile(path.join(dir, 'restored.md'), 'preexisting changes\n');
  repo.git('-C', dir, 'stash', 'push', '-q');
  repo.git('-C', dir, 'stash', 'pop', '-q');
  const stashAt = new Date(Date.now() - 2_000);
  await utimes(path.join(dir, 'restored.md'), stashAt, stashAt);
  for (const git of ['git', 'git -C .', 'git -c core.pager=cat --no-pager'])
    bus.emit('toolcall.updated', {
      ...command('s1', `Bash(${git} stash pop)`, stashAt),
      id: git,
      endedAt: stashAt.toISOString(),
    });
  const old = new Date(Date.now() - 60_000);
  await writeFile(path.join(dir, 'old.pdf'), 'old');
  await utimes(path.join(dir, 'old.pdf'), old, old);
  const start = new Date();
  for (const folder of ['exports', 'node_modules', 'dist', 'build', '.hidden']) {
    await mkdir(path.join(dir, folder));
    await writeFile(path.join(dir, folder, 'shot.png'), 'png');
  }
  await utimes(path.join(dir, 'clean.md'), start, start);
  await writeFile(path.join(dir, 'edited.md'), 'new\n');
  bus.emit('toolcall.updated', command('s1', 'Bash(generate exports/shot.png)', start));
  await eventually(() => events.filter((e) => e.topic === 'preview.output').length >= 2);
  const list = await listPreview(call, checkout.id);
  expect(
    list
      .filter((i) => i.origin === 'agent-output')
      .map((i) => i.path)
      .sort(),
  ).toEqual(['edited.md', 'exports/shot.png']);
  const main = await listPreview(call, root.id);
  expect(main.every((i) => i.origin === 'file')).toBe(true);
  await Promise.all(ctx.onStop.map((stop) => stop()));
});

it('credits a named file to the right overlapping command in a plain folder and clears archived chats', async () => {
  const { ctx, router, bus, sessions, repos, events, call } = await testContext();
  registerPreview(router, ctx);
  const repo = await repos.open(await tempDir(), true);
  const parent = { id: 'parent', repoId: repo.id, worktreePath: repo.path } as SessionSummary;
  const child = { ...parent, id: 'child', parentId: parent.id, origin: 'subagent' } as SessionSummary;
  for (const summary of [parent, child]) sessions.sessions.set(summary.id, { summary, items: [] });
  const start = new Date();
  const named = command(child.id, 'Bash(make "chart draft.svg")', start);
  const other = command(parent.id, 'Bash(run-report report.pdf)', start);
  bus.emit('toolcall.updated', { ...named, status: 'running', endedAt: undefined });
  await writeFile(path.join(repo.path, 'chart draft.svg'), 'svg');
  await writeFile(path.join(repo.path, 'report.pdf'), 'pdf');
  await writeFile(path.join(repo.path, 'extra.csv'), 'a,b');
  bus.emit('toolcall.updated', { ...other, endedAt: new Date().toISOString() });
  await eventually(() =>
    events.some((e) => e.topic === 'preview.output' && (e.data as PreviewItem).path === 'extra.csv'),
  );
  bus.emit('toolcall.updated', { ...named, endedAt: new Date().toISOString() });
  await eventually(() =>
    events.some((e) => e.topic === 'preview.output' && (e.data as PreviewItem).path === 'chart draft.svg'),
  );
  const listed = () => listPreview(call, repo.id);
  const initial = await listed();
  expect(initial).toHaveLength(3);
  expect(initial.find((i) => i.path === 'chart draft.svg')).toMatchObject({
    origin: 'agent-output',
    sessionId: child.id,
  });
  const beforeArchive = events.length;
  for (const summary of [child, parent]) {
    const archived = { ...summary, archived: true };
    sessions.sessions.set(summary.id, { summary: archived, items: [] });
    bus.emit('session.updated', archived);
  }
  await eventually(
    () => events.slice(beforeArchive).filter((e) => e.topic === 'preview.changed').length === 2,
  );
  expect((await listed()).map((i) => i.origin)).toEqual(['file', 'file', 'file']);
  await Promise.all(ctx.onStop.map((stop) => stop()));
});

it('asks the repository a file belongs to, also inside a clone', async () => {
  const { ctx, router, bus, sessions, repos, events, call } = await testContext();
  registerPreview(router, ctx);
  const outer = await newRepo({ 'README.md': 'outer\n' });
  const repo = await repos.open(outer.dir, true);
  const s = { id: 's1', repoId: repo.id, worktreePath: repo.path } as SessionSummary;
  sessions.sessions.set(s.id, { summary: s, items: [] });
  const start = new Date();
  const run = async (id: string, title: string) => {
    bus.emit('toolcall.updated', { ...command(s.id, title, start), id });
    await writeFile(path.join(repo.path, `${id}.csv`), 'a,b');
    bus.emit('toolcall.updated', {
      ...command(s.id, `Bash(make ${id}.csv)`, start),
      id: `${id}-marker`,
      endedAt: new Date().toISOString(),
    });
    await eventually(() =>
      events.some((e) => e.topic === 'preview.output' && (e.data as PreviewItem).path === `${id}.csv`),
    );
  };
  // A clone inside the checkout: its own files are no work of the agent, a new one in it is.
  const inner = path.join(repo.path, 'deps', 'docs');
  await mkdir(inner, { recursive: true });
  outer.git('-C', inner, 'init', '-q');
  await writeFile(path.join(inner, 'guide.md'), 'guide');
  outer.git('-C', inner, 'add', '.');
  outer.git('-C', inner, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x');
  await writeFile(path.join(inner, 'made.md'), 'made');
  await run('one', 'Bash(git clone x deps/docs)');
  const found = (await listPreview(call, repo.id)).filter((i) => i.origin === 'agent-output');
  expect(found.map((i) => i.path)).toContain('deps/docs/made.md');
  expect(found.map((i) => i.path)).not.toContain('deps/docs/guide.md');
  await Promise.all(ctx.onStop.map((stop) => stop()));
});

it('shows a file that waited for a command which then failed', async () => {
  const { ctx, router, bus, sessions, repos, events } = await testContext();
  registerPreview(router, ctx);
  const repo = await repos.open(await tempDir(), true);
  for (const id of ['a', 'b'])
    sessions.sessions.set(id, {
      summary: { id, repoId: repo.id, worktreePath: repo.path } as SessionSummary,
      items: [],
    });
  const start = new Date();
  const b = {
    ...command('b', 'Bash(sign report.pdf)', start),
    status: 'running' as const,
    endedAt: undefined,
  };
  bus.emit('toolcall.updated', b);
  await writeFile(path.join(repo.path, 'report.pdf'), 'pdf');
  await writeFile(path.join(repo.path, 'extra.csv'), 'a,b');
  bus.emit('toolcall.updated', command('a', 'Bash(make all)', start));
  const shown = (name: string) =>
    events.some((e) => e.topic === 'preview.output' && (e.data as PreviewItem).path === name);
  await eventually(() => shown('extra.csv'));
  expect(shown('report.pdf')).toBe(false);
  bus.emit('toolcall.updated', { ...b, status: 'failed' });
  await eventually(() => shown('report.pdf'));
  await Promise.all(ctx.onStop.map((stop) => stop()));
});

function command(sessionId: string, title: string, start: Date): ToolCall {
  return {
    id: 'command',
    sessionId,
    kind: 'execute',
    title,
    status: 'completed',
    startedAt: start.toISOString(),
    endedAt: new Date().toISOString(),
  };
}

async function listPreview(
  call: Awaited<ReturnType<typeof testContext>>['call'],
  repoId: string,
): Promise<PreviewItem[]> {
  const response = await call('preview.list', { repoId });
  if (!response.ok) throw new Error(response.error.message);
  return response.result as PreviewItem[];
}

it('resolves an explicit chat target past the folder scan limit without listing private paths', async () => {
  const root = await realpath(await tempDir('preview-large-'));
  const { ctx, router, call } = await testContext();
  registerPreview(router, ctx);
  const repo = await ctx.repos.open(root, true);
  const pdf = 'marketing/report.pdf';
  await mkdir(path.join(root, 'marketing'));
  await writeFile(path.join(root, pdf), 'report');
  await writeFile(path.join(root, '.hidden.pdf'), 'private');
  for (let n = 0; n < 3000; n += 100) {
    await Promise.all(Array.from({ length: 100 }, (_, i) => writeFile(path.join(root, `a${n + i}.txt`), '')));
  }
  const repoId = repo.id;
  expect(await call('preview.list', { repoId })).toMatchObject({ result: [] });
  expect(await call('preview.list', { repoId, target: pdf })).toMatchObject({
    result: [{ path: pdf, kind: 'pdf', size: 6 }],
  });
  expect(await call('preview.list', { repoId, target: 'a1.txt' })).toMatchObject({
    result: [{ path: 'a1.txt', kind: 'text' }],
  });
  for (const target of ['.hidden.pdf', '../report.pdf']) {
    expect(await call('preview.list', { repoId, target })).toMatchObject({ result: [] });
  }
});

it('opens Swift source directly without including it in the document sidebar', async () => {
  const target = 'App/Packages/SampleUI/Sources/FeatureHome/HomeView.swift';
  const { dir } = await newRepo({ [target]: 'import SwiftUI', 'private.pem': 'sensitive' });
  const { ctx, router, call } = await testContext();
  registerPreview(router, ctx);
  const { id: repoId } = await ctx.repos.open(dir);
  expect(await call('preview.list', { repoId })).toMatchObject({ result: [] });
  expect(await call('preview.list', { repoId, target: 'private.pem' })).toMatchObject({ result: [] });
  expect(await call('preview.list', { repoId, target })).toMatchObject({
    result: [{ path: target, kind: 'text', size: 14 }],
  });
});

it('matches a literal chat target in Git and respects ignored files', async () => {
  const { dir } = await newRepo({ 'plan[1].pdf': 'version', '.gitignore': 'ignored.pdf\n' });
  await writeFile(path.join(dir, 'ignored.pdf'), 'private');
  const { ctx, router, call } = await testContext();
  registerPreview(router, ctx);
  const { id: repoId } = await ctx.repos.open(dir, true);
  expect(await call('preview.list', { repoId, target: 'plan[1].pdf' })).toMatchObject({
    result: [{ path: 'plan[1].pdf', kind: 'pdf' }],
  });
  expect(await call('preview.list', { repoId, target: 'ignored.pdf' })).toMatchObject({ result: [] });
});
