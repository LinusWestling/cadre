import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import {
  type Automation,
  type AutomationInput,
  type AutomationRun,
  type AutomationState,
  nextAutomationTime,
} from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import type { Router } from '../../core/router.ts';
import type { Connectors } from '../connectors/index.ts';
import {
  type AutomationAgentAccess,
  automationOverview,
  automationProposals,
  draftFor,
  missingSetup,
} from './proposals.ts';
import { type CreateSession, startAutomationSession } from './startSession.ts';
import { type AutomationData, integrationProblem, upgradeAutomations } from './stored.ts';

export type { AutomationAgentAccess } from './proposals.ts';

type Ref = Pick<Automation, 'id' | 'revision'>;
const requireJob = (data: AutomationData, ref: Ref) =>
  data.jobs.find((j) => j.id === ref.id && j.revision === ref.revision) ??
  fail('conflict', 'Automation changed. Reopen it and try again.');

/** A schedule, or the user, starts a normal session in the automation's repository. */
export function registerAutomations(
  router: Router,
  ctx: DaemonContext,
  connectors: Pick<Connectors, 'list' | 'keyWorks'>,
  createSession: CreateSession,
): AutomationAgentAccess {
  const file = path.join(ctx.config.dataDir, 'automations.json');
  let cached: AutomationData | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let stopped = false;
  const active = new Map<string, AbortController>();
  const running = new Set<Promise<AutomationRun>>();

  async function load(): Promise<AutomationData> {
    const { jobs, runs } = upgradeAutomations(await readJson(file, {}), await connectors.list());
    // A run that was starting when the app closed never told us how it went.
    return {
      jobs,
      runs: runs.map((r) =>
        r.status === 'starting' ? { ...r, status: 'failed', problem: 'The app closed.' } : r,
      ),
    };
  }
  function serial<T>(fn: (data: AutomationData) => T | Promise<T>) {
    const result = queue.then(async () => {
      cached ??= await load();
      return fn(cached);
    });
    queue = result.catch(() => undefined);
    return result;
  }
  async function commit(data: AutomationData) {
    await writeJson(file, data, 'compact');
    cached = data;
    ctx.bus.emit('automations.changed', data);
  }
  const visible = (job: AutomationInput) => ctx.repos.recent().some((r) => r.id === job.repoId && !r.hidden);
  async function check(j: AutomationInput) {
    return visible(j) ? integrationProblem(j, await connectors.list()) : 'Repository unavailable.';
  }

  router.register('automations.list', () => serial((data): AutomationState => data));
  async function saveJob(data: AutomationData, input: AutomationInput, old?: Automation) {
    if (!old && data.jobs.length >= 100) fail('bad_request', 'Limit of 100 automations reached.');
    const problem = await check(input);
    // One that already has the problem can still be edited. Its runs say what is wrong.
    const known = old?.enabled && old.integration === input.integration && old.repoId === input.repoId;
    if (input.enabled && problem && !known) fail('bad_request', problem);
    const job: Automation = {
      ...input,
      id: old?.id ?? randomUUID(),
      revision: (old?.revision ?? 0) + 1,
      nextAt: nextAutomationTime(input.schedule, Date.now(), old),
    };
    await commit({ ...data, jobs: old ? data.jobs.map((j) => (j === old ? job : j)) : [...data.jobs, job] });
    active.get(job.id)?.abort();
    return job;
  }
  router.register('automations.save', ({ input, existing }) =>
    serial((data) => saveJob(data, input, existing && requireJob(data, existing))),
  );
  // An agent only leaves a draft. Saving one is the user's answer, on this computer.
  const proposals = automationProposals(ctx);
  router.register('automations.proposals', proposals.list);
  router.register('automations.respond', ({ id, input }) =>
    serial(async (data) => {
      const proposal = proposals.require(id);
      const job = input ? await saveJob(data, input) : null;
      proposals.remove(proposal);
      return job;
    }),
  );
  router.register('automations.remove', (ref) =>
    serial(async (data) => {
      const job = requireJob(data, ref);
      await commit({
        jobs: data.jobs.filter((j) => j !== job),
        runs: data.runs.filter((r) => r.automationId !== job.id),
      });
      active.get(job.id)?.abort();
      return null;
    }),
  );

  /** Null when the picked server can be used. A server that does not answer is left to the agent. */
  async function blocked(job: Automation, signal: AbortSignal) {
    const problem = await check(job);
    // An abort that came during the check fires no event for `once` to wait on.
    if (problem || !job.integration || signal.aborted) return problem ?? null;
    const works = await Promise.race([
      connectors.keyWorks(job.integration),
      once(signal, 'abort').then(() => true),
    ]);
    return works ? null : `${job.integration} rejected its key.`;
  }

  async function run(ref: Ref, scheduled: boolean): Promise<AutomationRun> {
    const controller = new AbortController();
    const { signal } = controller;
    // The run and its next time are saved first, so a crash after this never starts the same run twice.
    const { job, started } = await serial(async (data) => {
      const job = requireJob(data, ref);
      if (stopped || active.has(job.id) || (scheduled && (!job.enabled || job.nextAt > Date.now())))
        fail('conflict', 'Automation is no longer due or already starting.');
      if (!visible(job)) fail('conflict', 'Repository unavailable.');
      const at = Date.now();
      const started: AutomationRun = { id: randomUUID(), automationId: job.id, at, status: 'starting' };
      const next = scheduled ? { ...job, nextAt: nextAutomationTime(job.schedule, at) } : job;
      await commit({
        jobs: data.jobs.map((j) => (j === job ? next : j)),
        runs: [started, ...data.runs].slice(0, 100),
      });
      active.set(job.id, controller);
      return { job, started };
    });
    try {
      const outcome = await blocked(job, signal)
        .then(async (problem): Promise<Partial<AutomationRun>> => {
          if (problem) return { status: 'failed', problem };
          if (signal.aborted) return { status: 'failed', problem: 'It was changed while it started.' };
          const session = await startAutomationSession(ctx, createSession, job);
          return { status: 'started', sessionId: session.id };
        })
        .catch((e: unknown) => ({
          status: 'failed' as const,
          problem: e instanceof Error ? e.message : String(e),
        }));
      const done: AutomationRun = { ...started, ...outcome };
      await serial(async (data) => {
        if (data.runs.some((r) => r.id === done.id))
          await commit({ ...data, runs: data.runs.map((r) => (r.id === done.id ? done : r)) });
      });
      // A run the user stopped or edited away is no news to them.
      if (done.problem && !signal.aborted)
        ctx.bus.emit('automations.notice', { name: job.name, problem: done.problem });
      return done;
    } finally {
      active.delete(job.id);
    }
  }
  function start(ref: Ref, scheduled: boolean) {
    const result = run(ref, scheduled);
    running.add(result);
    const done = () => running.delete(result);
    void result.then(done, done);
    return result;
  }
  router.register('automations.run', (ref) => start(ref, false));
  let timer: NodeJS.Timeout | undefined;
  async function tick() {
    try {
      const due = await serial((data) =>
        data.jobs.filter((j) => j.enabled && j.nextAt <= Date.now() && visible(j)),
      );
      for (const job of due) {
        if (stopped) break;
        if (!active.has(job.id))
          await start(job, true).catch(() => {
            if (!stopped) ctx.log.warn('Automation interrupted');
          });
      }
    } catch {
      ctx.log.warn('Cannot load automations');
    }
    if (!stopped) {
      timer = setTimeout(tick, 15000);
      timer.unref();
    }
  }
  ctx.onStart.push(() => {
    void tick();
  });
  const off = ctx.bus.onAny((topic) => {
    if (topic !== 'repo.forgotten') return;
    for (const job of cached?.jobs ?? []) if (!visible(job)) active.get(job.id)?.abort();
  });
  ctx.onStop.push(async () => {
    stopped = true;
    off();
    clearTimeout(timer);
    for (const controller of active.values()) controller.abort();
    await Promise.allSettled([...running, queue]);
  });

  return {
    overview: (repoId) =>
      serial(async (data) =>
        automationOverview(repoId, data.jobs, await connectors.list(), ctx.settings.get()),
      ),
    propose: (session, request) =>
      serial(async () => {
        const input = draftFor(session.repoId, request);
        if (!visible(input)) fail('bad_request', 'This repository is not open in the app.');
        return {
          id: proposals.put(session.id, input),
          needs: missingSetup(input.integration, await connectors.list()),
        };
      }),
  };
}
