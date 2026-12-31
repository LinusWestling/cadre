import { realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  BACKEND_PROVIDER,
  canConnectPrompt,
  type ParsedParams,
  PERSONAL_BOARD,
  type SessionSummary,
} from '@aieditor/shared';
import { connectSessionPage, connectTranscript, fitsConnectPrompt } from '../../core/connectPolicy.ts';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { Router } from '../../core/router.ts';
import { Signer } from '../../core/signing.ts';
import { GitError } from '../git/runner.ts';
import { listCheckouts } from '../worktrees/index.ts';
import { AgentProcesses } from './agentProcesses.ts';
import { registerParentAutoResume } from './autoResume.ts';
import { deleteArchived } from './deleteArchived.ts';
import { createImagesRoute, signedImageUrl } from './images.ts';
import { titleFrom } from './live.ts';
import { registerSessionFiles } from './localFiles.ts';
import { MemoryGuard } from './memoryGuard.ts';
import { mainTaskRepo } from './repoTasks.ts';

export interface SessionsModuleOptions {
  /** A fresh worktree off the repo's main checkout, for session.create `worktree: 'new'` (the worktrees module). */
  newWorktree: (mainPath: string, branchHint: string) => Promise<string>;
}

export interface SessionsRuntime {
  /**
   * Every process the agents of this workspace hold (pid → start time), as of the last process scan (every `MEMORY_CHECK_MS`).
   * Empty on Windows.
   */
  agentProcesses: (repoId: string) => ReadonlyMap<number, string>;
  /** What `session.create` does, for modules that start a normal session for the user. */
  create: (params: ParsedParams<'session.create'>) => Promise<SessionSummary>;
}

/** Checkouts of the repo at `repoPath` (main + linked worktrees), as real paths. */
async function worktreePaths(repoPath: string): Promise<string[]> {
  const checkouts = await listCheckouts(repoPath).catch((e) => {
    if (e instanceof GitError) return [];
    throw e;
  });
  return Promise.all(checkouts.map((c) => realpath(c.path).catch(() => c.path)));
}

/**
 * Sessions module (W2): agents.list, session.*, permission.* on top of
 * `ctx.sessions` (the live registry, modules/sessions/live.ts).
 */
export function registerSessions(
  router: Router,
  ctx: DaemonContext,
  opts: SessionsModuleOptions,
): SessionsRuntime {
  const reg = ctx.sessions;
  let agentProcesses: SessionsRuntime['agentProcesses'] = () => new Map();
  registerParentAutoResume(ctx);
  // Not on Windows: no `ps`.
  if (process.platform !== 'win32') {
    const held = new AgentProcesses({
      file: path.join(ctx.config.dataDir, 'agent-processes.json'),
      log: ctx.log,
    });
    agentProcesses = (repoId) =>
      new Map(reg.processes().flatMap((p) => (p.session.repoId === repoId ? held.held(p.session.id) : [])));
    const memory = new MemoryGuard({
      processes: () => reg.processes(),
      sleep: (id, note, minIdleMs) => reg.sleep(id, note, minIdleMs),
      warn: (id, text) => reg.memoryWarning(id, text),
      tell: (id, text) => reg.prompt(id, text, 'desktop', undefined, true),
      tellWorking: (id, text) => reg.tellWorking(id, text),
      halt: (id, note, resume) => reg.haltForMemory(id, note, resume),
      cancel: (id) => reg.cancel(id),
      limits: () => ctx.settings.get(),
      scan: (roots) => held.scan(roots),
      settled: () => held.settled(),
      stopOrphans: (id) => held.stopOrphans(id),
    });
    ctx.onStart.push(() => {
      held.start();
      memory.start();
    });
    // Runs after every CLI is closed (daemon.ts stops the sessions first): what they left goes too (D14).
    ctx.onStop.push(async () => {
      memory.stop();
      await held.stop();
    });
  }
  const signer = new Signer();
  registerSessionFiles(router, ctx, signer);
  ctx.httpRoutes.push(createImagesRoute(signer, ctx.config.dataDir));
  router.register('session.imageUrl', (p) => {
    if (!reg.get(p.sessionId)) fail('not_found', 'no such session');
    return signedImageUrl(signer, p.sessionId, p.imageId);
  });

  router.register('agents.list', (p) => reg.probeAll(p.refresh ?? false));
  router.register('session.list', (p) => reg.list(p.repoId ? { repoId: p.repoId } : {}));
  router.register('session.listPage', ({ after }, caller) => {
    if (!caller.connect) return fail('forbidden', 'This request requires Connect.');
    return connectSessionPage(reg.list(), after);
  });
  const boardRoot = async (id: string) =>
    id === PERSONAL_BOARD ? id : mainTaskRepo(id, (await ctx.repos.requireLocation(id)).path);
  router.register('session.board', async (p) => reg.board(await boardRoot(p.repoId)));
  router.register('session.createBoardTask', async (p, caller) => {
    if (caller.role !== 'desktop' && (p.sourceUrl || p.sourceTodoId))
      return fail('forbidden', 'Use Move to board to link a to-do.');
    return reg.createBoardTask({ ...p, repoId: await boardRoot(p.repoId) });
  });
  router.register('session.changeBoard', async (p, caller) => {
    if (p.change.kind === 'columns' && caller.role !== 'desktop')
      return fail('forbidden', 'Manage columns on desktop.');
    if (p.change.kind === 'edit' && p.change.transfer)
      p.change.transfer.repoId = await boardRoot(p.change.transfer.repoId);

    await reg.changeBoard({ ...p, repoId: await boardRoot(p.repoId) });
    return null;
  });
  router.register('session.bindTask', (p) => reg.bindTask(p));
  router.register('session.listTasks', () => reg.listTasks());
  router.register('session.archiveTask', async ({ repoId, revision, taskId }) => {
    await reg.archiveTask(repoId, revision, taskId);
    return null;
  });
  router.register('session.deleteArchivedTasks', async ({ tasks }) => {
    await reg.deleteArchivedTasks(tasks);
    return null;
  });
  router.register('session.restoreTask', async ({ repoId, revision, taskId }) => {
    await reg.restoreTask(repoId, revision, taskId);
    return null;
  });
  router.register('session.setTask', (p) => reg.setTask(p));
  router.register('session.dismissTaskOffer', async ({ sessionId, offerId }) => {
    await reg.dismissTaskOffer(sessionId, offerId);
    return null;
  });
  router.register('session.deleteTask', async ({ sessionId, revision, taskId }) => {
    const s = reg.get(sessionId) ?? fail('not_found', 'no such session');
    if (s.parentId || s.origin !== 'user') fail('bad_request', 'Only a parent chat can delete a task.');
    await reg.updateRepoTask(sessionId, revision, null, { user: true, taskId });
    return null;
  });
  router.register('session.get', (p, caller) => {
    const summary = reg.get(p.sessionId) ?? fail('not_found', 'no such session');
    const transcript = caller.connect
      ? connectTranscript((since) => reg.transcript(p.sessionId, since), p.since)
      : reg.transcript(p.sessionId, p.since);
    return { summary, ...transcript };
  });

  const starting = new Map<string, Promise<SessionSummary>>();
  async function create(p: ParsedParams<'session.create'>) {
    const repo = await ctx.repos.requireLocation(p.repoId);
    let cwd: string;
    // A plain folder has no worktrees: its sessions work in the folder itself.
    const own = typeof p.worktree === 'object' && path.resolve(p.worktree.path) === repo.path;
    if (p.worktree === 'main' || (repo.kind === 'folder' && (p.worktree === 'new' || own))) cwd = repo.path;
    else if (p.worktree === 'new')
      cwd = await opts.newWorktree(repo.mainPath, titleFrom(p.title ?? p.prompt));
    else {
      const want = await realpath(path.resolve(p.worktree.path)).catch(() =>
        fail('not_found', 'no such worktree'),
      );
      const known = await worktreePaths(repo.path);
      if (!known.includes(want)) fail('forbidden', 'not a worktree of this repository');
      cwd = want;
    }
    return reg.create({
      repoId: p.repoId,
      taskStart: p.taskStart,
      taskRepoId: await mainTaskRepo(p.repoId, repo.path),
      cwd,
      provider: p.provider,
      ...(p.connectorScope ? { connectorScope: p.connectorScope } : {}),
      ...(p.backend ? { backend: p.backend } : {}),
      ...(p.mode ? { mode: p.mode } : {}),
      ...(p.title ? { title: p.title } : {}),
      ...(p.model ? { model: p.model } : {}),
      ...(p.effort ? { effort: p.effort } : {}),
      ...(p.prompt ? { prompt: p.prompt } : {}),
    });
  }
  router.register('session.create', (p, caller) => {
    if (p.connectorScope && caller.role !== 'desktop') fail('forbidden', 'Select integrations on desktop.');
    if (!p.taskStart) return create(p);
    if (!p.prompt?.trim()) return fail('bad_request', 'Write an opening prompt.');
    const key = p.repoId + ':' + p.taskStart.clientSendId;
    const existing = reg
      .list()
      .find((s) => s.repoId === p.repoId && s.taskStartId === p.taskStart?.clientSendId);
    if (existing) return existing;
    const pending = starting.get(key);
    if (pending) return pending;
    const result = create(p).finally(() => starting.delete(key));
    starting.set(key, result);
    return result;
  });

  router.register('session.prompt', async (p, caller) => {
    const signal = caller.connect;
    const { sessionId } = p;
    const parity = () => caller.connectScope?.() === 'parity';
    const needsParity =
      signal &&
      (!p.text.trim() ||
        p.text.trimStart().startsWith('/') ||
        Array.from(p.text).some((c) => c !== '\n' && c !== '\t' && /\p{Cc}/u.test(c)));
    // A queued command must still be permitted when the CLI is ready to accept it.
    const canDeliver = signal
      ? () => {
          const session = reg.get(sessionId);
          if (signal.aborted || !session) return false;
          return (
            parity() || (!needsParity && canConnectPrompt(session) && !reg.permissions(sessionId).length)
          );
        }
      : undefined;
    if (canDeliver) {
      if (!canDeliver()) fail('forbidden', 'Send this message from the desktop.');
      if (p.images?.length || !fitsConnectPrompt(p.text, p.clientSendId)) {
        if (parity()) fail('unsupported', 'Send this from the desktop.');
        fail('forbidden', 'Send this message from the desktop.');
      }
    }
    await reg.prompt(sessionId, p.text, caller.role, p.images, false, p.clientSendId, canDeliver);
    return null;
  });
  router.register('session.cancel', async (p) => {
    await reg.cancel(p.sessionId);
    return null;
  });
  router.register('session.close', async (p) => {
    await reg.archive(p.sessionId, true);
    return null;
  });
  router.register('session.retry', (p) => reg.retry(p.sessionId, 'user'));
  router.register('session.archive', (p) => reg.archive(p.sessionId, p.archived));
  router.register('session.delete', (p) => deleteArchived(reg, p.sessionIds));
  router.register('agents.models', (p) => reg.models(p.backend, p.refresh ?? false));
  // Switches that restart the CLI: `force` stops running sub-agents, `source` goes to the relaunch log.
  const relaunch = (method: string, p: { force?: boolean }, caller: { role: string }) => ({
    ...(p.force ? { force: true } : {}),
    source: { method, role: caller.role },
  });
  router.register('session.setEffort', (p, c) =>
    reg.setEffort(p.sessionId, p.effort, relaunch('session.setEffort', p, c)),
  );
  router.register('session.setModel', (p, c) =>
    reg.setModel(p.sessionId, p.model, relaunch('session.setModel', p, c)),
  );
  router.register('session.setMode', (p, c) =>
    reg.setMode(p.sessionId, p.mode, {
      ...(p.confirmYolo !== undefined ? { confirmYolo: p.confirmYolo } : {}),
      ...relaunch('session.setMode', p, c),
    }),
  );
  router.register('session.revertEdit', (p) => reg.revertEdit(p.sessionId, p.toolCallId));

  router.register('session.external.list', async (p) => {
    const repo = await ctx.repos.requireLocation(p.repoId);
    const backend = reg.backend(p.backend) ?? fail('unsupported', 'backend not available');
    if (!backend.listExternal) return [];
    return backend.listExternal(repo.path);
  });
  router.register('session.resume', async (p) => {
    const repo = await ctx.repos.requireLocation(p.repoId);
    const backend = reg.backend(p.backend) ?? fail('unsupported', 'backend not available');
    const past = (await backend.listExternal?.(repo.path).catch(() => [])) ?? [];
    const title = past.find((s) => s.externalId === p.externalId)?.title;
    return reg.create({
      repoId: p.repoId,
      taskRepoId: await mainTaskRepo(p.repoId, repo.path),
      cwd: repo.path,
      provider: BACKEND_PROVIDER[p.backend],
      backend: p.backend,
      resumeExternalId: p.externalId,
      title: title ?? 'Resumed CLI session',
    });
  });

  router.register('permission.list', (p) => reg.permissions(p.sessionId));
  router.register('permission.respond', async (p, caller) => {
    await reg.respondPermission(p.requestId, p.optionId, caller.role, p.note ?? false);
    return null;
  });
  router.register('permission.answer', async (p, caller) => {
    await reg.answerQuestion(p.requestId, p.answers, caller.role);
    return null;
  });
  router.register('session.unsent', async (p) => {
    await reg.unsent(p.sessionId, p.itemId, p.action);
    return null;
  });
  return { agentProcesses, create };
}

export { mainTaskRepo };
