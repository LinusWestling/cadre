import type { GitTaskChecks, ParsedParams, SessionSummary } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { RepoRef } from './action.ts';
import { type CheckoutSnapshot, checkoutSnapshot, checkPlan } from './task.ts';
import { taskProcess } from './taskProcess.ts';

interface Trust {
  repo: RepoRef;
  key: string;
}

interface Run {
  queued?: Trust;
  revision: string;
  state: GitTaskChecks['state'];
  output: string;
  controller: AbortController;
}

/** Trust is held by the desktop daemon only for its lifetime, one real checkout and manifest at a time. */
export function projectChecks(ctx: DaemonContext, notify: (repo: RepoRef) => Promise<void>) {
  const trusted = new Map<string, Trust>();
  const runs = new Map<string, Run>();
  const working = new Set<string>();
  const pending = new Set<Promise<void>>();
  let stopped = false;

  function state(repo: RepoRef, snapshot: CheckoutSnapshot): GitTaskChecks {
    const run = runs.get(repo.id);
    const { plan, revision } = snapshot;
    if (trusted.get(repo.path)?.key !== plan.key) trusted.delete(repo.path);
    if (run && run.state !== 'running' && run.revision !== revision) run.state = 'stale';
    return {
      scripts: plan.scripts,
      automatic: trusted.has(repo.path),
      state: run?.state ?? 'unrun',
      output: run?.output,
    };
  }

  async function execute(repo: RepoRef, snapshot: CheckoutSnapshot, run: Run) {
    const signal = run.controller.signal;
    const append = (text: string) => {
      run.output = (run.output + text).slice(-16_000);
    };
    try {
      for (const { name } of snapshot.plan.scripts) {
        if (stopped || signal.aborted) return;
        if ((await checkPlan(repo.path)).key !== snapshot.plan.key) {
          trusted.delete(repo.path);
          run.state = 'stale';
          return;
        }
        append(`$ npm --ignore-scripts run ${name}\n`);
        const result = await taskProcess(repo.path, 'npm', ['--ignore-scripts', 'run', name], signal, append);
        if (result.code !== 0) {
          if (result.code === -1) append(`\n${result.stderr}\n`);
          append(`\n${name} failed (exit ${result.code})\n`);
          run.state = 'failed';
          return;
        }
        append(`\n${name} passed\n`);
      }
      run.state = 'passed';
    } catch (e) {
      append(String(e));
      run.state = 'failed';
    } finally {
      if (signal.aborted) run.state = 'cancelled';
      if (!stopped && !signal.aborted && run.queued && trusted.get(repo.path) === run.queued)
        await checkLatest(run.queued, signal).catch(logAutomaticError);
      if (!stopped) await notify(repo);
    }
  }

  function start(repo: RepoRef, snapshot: CheckoutSnapshot) {
    if (stopped || runs.get(repo.id)?.state === 'running') fail('conflict', 'Checks are already running.');
    if (snapshot.blocked) fail('conflict', snapshot.blocked);
    if (!snapshot.plan.scripts.length) fail('bad_request', 'No supported project checks found.');
    const run: Run = {
      revision: snapshot.revision,
      controller: new AbortController(),
      state: 'running',
      output: '',
    };
    runs.set(repo.id, run);
    const work = execute(repo, snapshot, run);
    pending.add(work);
    void work.finally(() => pending.delete(work));
  }

  async function change(repo: RepoRef, p: ParsedParams<'git.taskChecks'>) {
    if (p.action === 'disable') trusted.delete(repo.path);
    if (p.action === 'cancel') runs.get(repo.id)?.controller.abort();
    const snapshot = await checkoutSnapshot(repo);
    if ('revision' in p) {
      if (p.revision !== snapshot.revision)
        fail('conflict', 'The checkout changed. Review the checks again.');
      start(repo, snapshot);
      if (p.action === 'enable') trusted.set(repo.path, { repo, key: snapshot.plan.key });
    }
    return state(repo, snapshot);
  }

  // Only an observed running → finished turn can trigger a run, never reopening a chat or editing a file.
  async function automatic(s: SessionSummary) {
    const trust = trusted.get(s.worktreePath);
    if (!trust || stopped || s.origin === 'subagent') return;
    if (s.statusLine === 'stopping') {
      working.delete(s.id);
      return;
    }
    if (s.state === 'running') {
      working.add(s.id);
      return;
    }
    if (s.state === 'waiting' || !working.delete(s.id)) return;
    if (
      s.archived ||
      s.interruptedAt ||
      s.usagePause ||
      !['idle', 'done'].includes(s.state) ||
      /^(stopp|error|interrupt|cancel)/i.test(s.statusLine ?? '')
    )
      return;
    if (await checkLatest(trust)) await notify(trust.repo);
  }

  async function checkLatest(trust: Trust, signal?: AbortSignal): Promise<boolean | undefined> {
    const { repo } = trust;
    // Coalesce completed turns behind one run. Read the checkout only when it can be checked.
    const active = runs.get(repo.id);
    if (active?.state === 'running') {
      active.queued = trust;
      return;
    }
    const snapshot = await checkoutSnapshot(repo);
    if (stopped || signal?.aborted || trusted.get(repo.path) !== trust || snapshot.blocked) return;
    // A manual or automatic run may have started while we read the snapshot.
    if (runs.get(repo.id) !== active) return checkLatest(trust, signal);
    const current = state(repo, snapshot);
    if (!current.automatic || current.state === 'passed') return;
    if (
      ctx.sessions
        .list()
        .some(
          (other) =>
            !other.archived &&
            other.worktreePath === repo.path &&
            ['starting', 'running', 'waiting', 'paused', 'login-needed'].includes(other.state),
        )
    )
      return;
    start(repo, snapshot);
    return true;
  }

  function logAutomaticError(e: unknown) {
    ctx.log.warn('Automatic checks failed', { error: String(e) });
  }

  const off = ctx.bus.onAny((topic, data) => {
    if (topic === 'session.removed') working.delete((data as { sessionId: string }).sessionId);
    if (topic === 'session.updated' && trusted.size)
      void automatic(data as SessionSummary).catch(logAutomaticError);
  });
  ctx.onStop.push(async () => {
    stopped = true;
    off();
    for (const run of runs.values()) run.controller.abort();
    await Promise.allSettled(pending);
  });
  return { state, change };
}
