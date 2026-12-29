import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { APP_NAME } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { registerPreview } from '../src/modules/preview/index.ts';
import { repoIdFor } from '../src/modules/repos/index.ts';
import { ClaudeStatusLineWatcher, claudeDropDir } from '../src/modules/usage/claude-watcher.ts';
import { createWorktreeService, registerWorktrees } from '../src/modules/worktrees/index.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { newRepo } from './support/git.ts';
import { tempDir } from './support/tmp.ts';

const readJson = async (file: string) => JSON.parse(await readFile(file, 'utf8'));
const gone = (file: string) =>
  access(file).then(
    () => false,
    () => true,
  );

describe('a deleted chat leaves nothing behind', () => {
  it('releases a previous version’s checkout lock without deleting its archived chat', async () => {
    const { ctx, router, sessions } = await testContext();
    const repo = await newRepo();
    const cwd = path.join(await tempDir(), 'checkout');
    repo.git('worktree', 'add', '-qb', 'saved', cwd);
    const chat = await sessions.create({ repoId: 'r', cwd, provider: 'codex' });
    await sessions.archive(chat.id, true);
    const reason = `${APP_NAME} saved chat (${repoIdFor(ctx.config.dataDir)}). Do not unlock or remove. Delete archived chats in ${APP_NAME} to release.`;
    repo.git('worktree', 'lock', '--reason', reason, cwd);
    registerWorktrees(router, ctx, createWorktreeService(ctx));
    for (const stop of ctx.onStop) await stop();
    expect(repo.git('worktree', 'list', '--porcelain')).not.toContain('locked ');
    expect(sessions.get(chat.id)?.archived).toBe(true);
  });
  it('goes from the preview list and the worktree labels, and leaves those of other chats', async () => {
    const { ctx, router } = await testContext();
    const dir = ctx.config.dataDir;
    const outputs = path.join(dir, 'preview-outputs.json');
    const worktrees = path.join(dir, 'worktrees.json');
    const out = (sessionId: string) => ({ repoId: 'r', path: `${sessionId}.html`, sessionId, at: 1 });
    await writeFile(outputs, JSON.stringify([out('a'), out('b')]));
    const tag = (sessionId: string) => ({ sessionId, sessionTitle: `title ${sessionId}`, createdAt: 'x' });
    await writeFile(worktrees, JSON.stringify({ '/wt/a': tag('a'), '/wt/b': tag('b') }));
    registerPreview(router, ctx);
    registerWorktrees(router, ctx, createWorktreeService(ctx));

    ctx.bus.emit('session.removed', { sessionId: 'a' });

    await eventually(async () => (await readJson(outputs)).length === 1);
    expect(await readJson(outputs)).toEqual([out('b')]);
    await eventually(async () => !(await readJson(worktrees))['/wt/a'].sessionId);
    expect(await readJson(worktrees)).toEqual({ '/wt/a': { createdAt: 'x' }, '/wt/b': tag('b') });
  });

  it('takes its usage file along', async () => {
    const { ctx } = await testContext();
    const dir = claudeDropDir(ctx.config.dataDir);
    await mkdir(dir, { recursive: true });
    for (const id of ['a', 'b']) await writeFile(path.join(dir, `${id}.json`), '{}');
    const watcher = new ClaudeStatusLineWatcher(ctx.config.dataDir, {} as never, { get: () => undefined });
    await watcher.forget('a');
    expect(await gone(path.join(dir, 'a.json'))).toBe(true);
    expect(await gone(path.join(dir, 'b.json'))).toBe(false);
  });
});
