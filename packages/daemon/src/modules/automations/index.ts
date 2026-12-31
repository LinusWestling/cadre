import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  type Automation,
  type AutomationInput,
  type AutomationRun,
  type AutomationState,
  automationConnectorNames,
  automationSourceAvailable,
  type Connector,
  nextAutomationTime,
} from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import type { Router } from '../../core/router.ts';
import { type GitHubReader, githubIssues, sentryIssues } from './issues.ts';
import {
  type AutomationAgentAccess,
  automationOverview,
  automationProposals,
  draftFor,
  missingSetup,
} from './proposals.ts';
import { type CreateSession, startAutomationSession } from './startSession.ts';

export type { AutomationAgentAccess } from './proposals.ts';

interface Data {
  jobs: Automation[];
  runs: AutomationRun[];
  github: boolean;
  sentry: string | null;
}
type Ref = Pick<Automation, 'id' | 'revision'>;
const blank: Data = { jobs: [], runs: [], github: false, sentry: null };
const requireJob = (data: Data, ref: Ref) =>
  data.jobs.find((j) => j.id === ref.id && j.revision === ref.revision) ??
  fail('conflict', 'Automation changed. Reopen it and try again.');

/** A due schedule starts a normal session in its repository. A preview stops at a reviewable input. */
export function registerAutomations(
  router: Router,
  ctx: DaemonContext,
  connectors: () => Promise<Connector[]>,
  readGitHub: GitHubReader,
  createSession: CreateSession,
): AutomationAgentAccess {
  const file = path.join(ctx.config.dataDir, 'automations.json');
  let cached: Data | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let stopped = false;
  const active = new Map<string, AbortController>();
  const running = new Set<Promise<AutomationRun>>();
  function serial<T>(fn: (data: Data) => T | Promise<T>) {
    const result = queue.then(async () => {
      cached ??= await readJson(file, blank);
      return fn(cached);
    });
    queue = result.catch(() => undefined);
    return result;
  }
  async function grants({ github, sentry }: Data, includeMcp = true): Promise<AutomationState['access']> {
    return { github, sentry: !!sentry, mcp: includeMcp ? automationConnectorNames(await connectors()) : [] };
  }
  async function snapshot(data: Data): Promise<AutomationState> {
    return { jobs: data.jobs, runs: data.runs, access: await grants(data) };
  }
  async function commit(data: Data) {
    await writeJson(file, data, 'compact');
    cached = data;
    ctx.bus.emit('automations.changed', await snapshot(data));
  }
  const visible = (job: AutomationInput) => ctx.repos.recent().some((r) => r.id === job.repoId && !r.hidden);
  async function check(data: Data, j: AutomationInput) {
    if (!visible(j)) return 'Repository unavailable.';
    if (automationSourceAvailable(j.source, await grants(data, j.source.kind === 'mcp'))) return;
    return 'Automation access is off. Check Integrations.';
  }
  router.register('automations.list', () => serial(snapshot));
  router.register('automations.access', (access) =>
    serial(async (data) => {
      const updated =
        access.service === 'github' ? { ...data, github: access.enabled } : { ...data, sentry: access.token };
      await commit(updated);
      for (const j of data.jobs) if (j.source.kind === access.service) active.get(j.id)?.abort();
      return null;
    }),
  );
  async function saveJob(data: Data, input: AutomationInput, old?: Automation): Promise<Automation> {
    if (!old && data.jobs.length >= 100) fail('bad_request', 'Limit of 100 automations reached.');
    const problem = await check(data, input);
    if (input.enabled && problem) fail('bad_request', problem);
    const job = {
      ...input,
      id: old?.id ?? randomUUID(),
      revision: (old?.revision ?? 0) + 1,
      nextAt: nextAutomationTime(input.schedule, Date.now(), old),
    };
    await commit({
      ...data,
      jobs: old ? data.jobs.map((j) => (j === old ? job : j)) : [...data.jobs, job],
    });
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
        ...data,
        jobs: data.jobs.filter((j) => j !== job),
        runs: data.runs.filter((r) => r.job.id !== job.id),
      });
      active.get(job.id)?.abort();
      return null;
    }),
  );

  async function prepare(ref: Ref, preview: boolean): Promise<AutomationRun> {
    const controller = new AbortController();
    try {
      const { job, problem, token } = await serial(async (data) => {
        const job = requireJob(data, ref);
        if (stopped || active.has(job.id) || (!preview && (!job.enabled || job.nextAt > Date.now())))
          fail('conflict', 'Automation is no longer due or already running.');
        const problem = await check(data, job);
        if (stopped || !visible(job)) fail('conflict', 'Run canceled.');
        active.set(job.id, controller);
        return {
          job,
          problem,
          token: data.sentry,
        };
      });
      const source = job.source;
      const at = Date.now();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
      const read = async () => {
        if (problem) return { error: problem };
        switch (source.kind) {
          case 'none':
            return { context: '', count: 0 };
          case 'mcp':
            return { context: 'MCP · ' + source.name, count: 0 };
          case 'github':
            return githubIssues(readGitHub, ctx.config.dataDir, source.project, signal);
          case 'sentry':
            return sentryIssues(source.project, token ?? fail('forbidden', 'Access off'), signal);
        }
      };
      const result = await read().catch(() => ({
        error:
          source.kind === 'github'
            ? 'GitHub read failed. Check gh auth and repository access.'
            : 'Sentry read failed. Check the connection.',
      }));
      const run = await serial(async (data) => {
        const current = requireJob(data, ref);
        if (stopped || controller.signal.aborted || !visible(current)) fail('conflict', 'Run canceled.');
        const error = 'error' in result ? result.error : await check(data, current);
        const run: AutomationRun = {
          id: randomUUID(),
          job,
          at,
          preview,
          status: error ? 'failed' : 'ready',
          context: error ?? ('context' in result ? result.context : ''),
          count: !error && 'count' in result ? result.count : 0,
        };
        const jobs = preview
          ? data.jobs
          : data.jobs.map((j) =>
              j === current ? { ...j, nextAt: nextAutomationTime(j.schedule, Date.now()) } : j,
            );
        await commit({ ...data, jobs, runs: [run, ...data.runs].slice(0, 100) });
        return run;
      });
      if (preview) return run;
      const done = run.status === 'ready' ? await launch(run, controller.signal) : run;
      const failed = done.status === 'failed';
      if (job.notify !== 'never' && (job.notify === 'always' || done.count > 0 || failed)) {
        ctx.bus.emit('automations.notice', {
          name: job.name,
          failed,
          ...(done.sessionId ? { sessionId: done.sessionId } : {}),
        });
      }
      return done;
    } finally {
      if (active.get(ref.id) === controller) active.delete(ref.id);
    }
  }
  /** The run and its next time are saved first, so a crash here never starts the same run twice. */
  async function launch(run: AutomationRun, signal: AbortSignal): Promise<AutomationRun> {
    // Edited, removed or closed just now: the prepared run stays in the history to continue by hand.
    if (stopped || signal.aborted) return run;
    const done = await startAutomationSession(ctx, createSession, run).then(
      (s): AutomationRun => ({ ...run, sessionId: s.id }),
      (e: unknown): AutomationRun => ({
        ...run,
        status: 'failed',
        count: 0,
        context: `Could not start the session. ${e instanceof Error ? e.message : String(e)}`,
      }),
    );
    return serial(async (data) => {
      if (data.runs.some((r) => r.id === run.id))
        await commit({ ...data, runs: data.runs.map((r) => (r.id === run.id ? done : r)) });
      return done;
    });
  }
  function start(ref: Ref, preview: boolean) {
    const result = prepare(ref, preview);
    running.add(result);
    const done = () => running.delete(result);
    void result.then(done, done);
    return result;
  }
  router.register('automations.preview', (ref) => start(ref, true));
  let timer: NodeJS.Timeout | undefined;
  async function tick() {
    try {
      const due = await serial((data) =>
        data.jobs.filter((j) => j.enabled && j.nextAt <= Date.now() && visible(j)),
      );
      for (const job of due) {
        if (stopped) break;
        if (!active.has(job.id))
          await start(job, false).catch(() => {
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
    if (topic === 'repo.forgotten') {
      for (const job of cached?.jobs ?? []) if (!visible(job)) active.get(job.id)?.abort();
    }
    if (topic === 'connectors.changed')
      void serial(async (data) => {
        ctx.bus.emit('automations.changed', await snapshot(data));
      }).catch(() => ctx.log.warn('Cannot refresh automation access'));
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
        automationOverview(
          repoId,
          { jobs: data.jobs, access: await grants(data) },
          await connectors(),
          ctx.settings.get(),
        ),
      ),
    propose: (session, request) =>
      serial(async (data) => {
        const input = draftFor(session.repoId, request);
        if (!visible(input)) fail('bad_request', 'This repository is not open in the app.');
        const needs = missingSetup(input.source, await grants(data), await connectors());
        return { id: proposals.put(session.id, input), needs };
      }),
  };
}
