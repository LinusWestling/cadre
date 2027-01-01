import {
  type AgentBackendInfo,
  type Automation,
  automationInput,
  type SessionSummary,
} from '@aieditor/shared';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Empty, useNow } from '../../../design/index.ts';
import type { Origin } from '../../../design/motion.ts';
import { draftDefaults, draftProvider, lastPickFor } from '../../../domains/agents/picks.ts';
import { useAutomations, useSaveAutomation } from '../../../domains/automations/data.ts';
import { readyForProvider, setupReady } from '../../../domains/onboarding/logic.ts';
import { useSettings } from '../../../domains/settings/data.ts';
import { useApp } from '../../../state/app.tsx';
import { type Arrival, AutomationList } from './AutomationList.tsx';
import { AutomationPage } from './AutomationPage.tsx';
import { FirstAutomation } from './FirstAutomation.tsx';
import {
  currentRepoId,
  type Draft,
  draftOf,
  inputOf,
  inVisibleRepos,
  newDraft,
  sameFields,
} from './model.ts';
import { keepDraft, keptDraft, markOpeningSeen, openingSeen, type Unsaved } from './unsaved.ts';
import { useToolSetup } from './useToolSetup.tsx';
import './automations.css';

type View = { kind: 'list'; arrival?: Arrival } | { kind: 'new' } | { kind: 'page'; id: string };

export function Automations({
  agents,
  sessions,
  onOpenSession,
}: {
  agents: AgentBackendInfo[] | null;
  sessions: readonly SessionSummary[];
  onOpenSession: (id: string) => void;
}) {
  const { jobs, runs, loaded, error, retry, remove, removing, run, on, flip } = useAutomations();
  const writing = useSaveAutomation();
  const { repos, repo, labelOf, toast } = useApp();
  const { settings } = useSettings();
  const tools = useToolSetup();
  const now = useNow(30_000);
  /** One text at a time, for a new automation or an existing one. It survives a visit to a chat. */
  const [edit, setEdit] = useState<Unsaved | undefined>(keptDraft);
  const [view, setView] = useState<View>(() => {
    if (!edit) return { kind: 'list' };
    return edit.base ? { kind: 'page', id: edit.base.id } : { kind: 'new' };
  });
  /** The first automation holds the screen until its opening is over. */
  const [first, setFirst] = useState<{ job?: Automation }>();
  const scroller = useRef<HTMLDivElement>(null);
  const here = useRef(false);
  /** What is on screen now, for a save that began with an earlier text. */
  const latest = useRef(edit);

  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    latest.current = edit;
  }, [edit]);
  // What is being written, or has been, is no longer the user's to lose.
  const settled = writing.busy || !!first?.job;
  useEffect(() => keepDraft(settled ? undefined : edit), [settled, edit]);
  useEffect(() => {
    if (jobs.length && !first) markOpeningSeen();
  }, [jobs.length, first]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another screen starts at its top
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [view.kind]);

  const visibleRepos = repos.filter((r) => !r.hidden);
  const repoOptions = visibleRepos.map((r) => ({ id: r.id, label: labelOf(r) }));
  const visibleJobs = inVisibleRepos(jobs, visibleRepos, (job) => job.repoId);

  const blank = (): Draft => {
    const ready = agents?.filter(setupReady) ?? [];
    const provider = draftProvider(ready, settings?.defaultProvider, settings);
    const last = lastPickFor(provider);
    const info = readyForProvider(ready, provider, last.backend);
    return newDraft({
      repoId: currentRepoId(visibleRepos, repo?.id),
      provider,
      backend: info?.backend,
      ...draftDefaults(last, info, settings, new Set()),
    });
  };
  const change = (next: (draft: Draft) => Draft, base?: Automation) =>
    setEdit((e) => ({ draft: next(e?.draft ?? (base ? draftOf(base) : blank())), base: e?.base ?? base }));

  const leave = () => {
    const left = edit;
    const from = view;
    setView({ kind: 'list' });
    setEdit(undefined);
    writing.clear();
    if (!left || (left.base ? sameFields(left.draft, left.base) : !left.draft.prompt.trim())) return;
    toast('Changes not saved', 'info', {
      label: 'Undo',
      run: () => {
        // Undone from another screen: it is waiting here when the user comes back.
        keepDraft(left);
        setEdit(left);
        setView(from);
      },
    });
  };

  const save = async (draft: Draft, base: Automation | undefined, saved: (job: Automation) => void) => {
    // An integration that is not ready would fail every run. An old pick may be repaired later.
    if (!base || draft.integration !== base.integration) {
      const ready = tools.prepare(draft.integration, (name) =>
        change((d) => ({ ...d, integration: name, auto: false }), base),
      );
      if (!ready) return false;
    }
    const current = base && jobs.find((job) => job.id === base.id);
    const input = automationInput.safeParse({
      ...inputOf(draft),
      enabled: current?.enabled ?? draft.enabled,
    });
    if (!input.success) {
      toast(input.error.issues[0]?.message ?? 'Check the fields.', 'error');
      return false;
    }
    // A switch or a run since the editing began is no conflict; another text is, and the daemon says so.
    const existing = current && base && sameFields(base, current) ? current : base;
    const ok = await writing.save(saved, input.data, existing);
    if (!ok && !here.current) {
      keepDraft({ draft, base });
      toast(`${input.data.name} was not saved. Your text is kept in Automations.`, 'error');
    }
    // Refused because of a change made elsewhere: the user has now been told, so trying again replaces it.
    if (!ok && current && existing !== current) setEdit((e) => e && { ...e, base: current });
    return ok;
  };

  const arrive = (id: string, from: Origin | undefined, how: Arrival['how']) => {
    setFirst(undefined);
    setEdit(undefined);
    setView({ kind: 'list', ...(from ? { arrival: { id, from, how } } : {}) });
  };

  const create = async (draft: Draft, isFirst: boolean) => {
    if (isFirst) setFirst({});
    const ok = await save(draft, undefined, (job) => {
      if (!here.current) return toast(`${job.name} created`);
      // Typed while it was being created: unsaved changes to what now exists.
      const typed = latest.current?.draft;
      if (typed && !sameFields(typed, draft)) {
        setFirst(undefined);
        setEdit({ draft: typed, base: job });
        return setView({ kind: 'page', id: job.id });
      }
      if (isFirst && !openingSeen()) {
        markOpeningSeen();
        return setFirst({ job });
      }
      arrive(job.id, scroller.current?.querySelector('.auto-box')?.getBoundingClientRect(), 'fold');
    });
    if (!ok) setFirst(undefined);
  };

  const update = (draft: Draft, base: Automation) =>
    save(draft, base, (job) => {
      if (!here.current) return toast(`${job.name} saved`);
      // Typed while it was being saved: still unsaved, on top of what was.
      setEdit((e) => (e && !sameFields(e.draft, draft) ? { draft: e.draft, base: job } : undefined));
    });

  const runNow = (job: Automation) => {
    if (tools.prepare(job.integration, (name) => name === job.integration && void run(job))) void run(job);
  };

  function screen() {
    if (!loaded)
      return (
        <Empty icon="cycle" title={error ? undefined : 'Loading…'}>
          {error && (
            <>
              <span role="alert">{error}</span>
              <button type="button" className="btn sm" onClick={retry}>
                Retry
              </button>
            </>
          )}
        </Empty>
      );
    if (!visibleRepos.length) return <Empty icon="cycle" title="No repositories" />;
    const draft = edit?.draft ?? blank();
    const editing = { agents, repos: repoOptions, tools, now, busy: writing.busy, error: writing.error };
    if (first || (!visibleJobs.length && view.kind !== 'page'))
      return (
        <FirstAutomation
          {...editing}
          draft={draft}
          created={first?.job}
          onChange={change}
          onCreate={() => void create(draft, true)}
          onDone={(job, title, start) => {
            arrive(job.id, title, 'title');
            if (start) runNow(job);
          }}
        />
      );
    if (view.kind === 'new')
      return (
        <AutomationPage
          {...editing}
          draft={draft}
          onChange={change}
          onSubmit={() => void create(draft, false)}
          onBack={leave}
        />
      );
    if (view.kind === 'page') {
      const job = visibleJobs.find((j) => j.id === view.id);
      const base = edit?.base ?? job;
      if (!job || !base)
        return (
          <Empty
            icon="cycle"
            title={
              jobs.some((j) => j.id === view.id)
                ? 'Its repository is hidden.'
                : 'This automation was deleted.'
            }
          >
            <button type="button" className="btn sm" onClick={leave}>
              Automations
            </button>
            {edit && (
              <button
                type="button"
                className="btn sm pri"
                onClick={() => {
                  setEdit({ draft: edit.draft });
                  setView({ kind: 'new' });
                }}
              >
                Use the text in a new one
              </button>
            )}
          </Empty>
        );
      const shown = edit?.draft ?? draftOf(job);
      return (
        <AutomationPage
          key={job.id}
          {...editing}
          draft={shown}
          onChange={(next) => change(next, job)}
          onSubmit={() => void update(shown, base)}
          onBack={leave}
          existing={{
            job,
            on: on(job),
            onFlip: (enabled) => flip(job, enabled),
            dirty: !!edit && !sameFields(edit.draft, base),
            onDiscard: () => setEdit(undefined),
            runs: runs.filter((r) => r.automationId === job.id).sort((a, b) => b.at - a.at),
            sessions,
            onRun: () => runNow(job),
            onOpenSession,
            removing,
            onRemove: async () => {
              if (!(await remove(job))) return;
              setEdit(undefined);
              setView({ kind: 'list' });
            },
          }}
        />
      );
    }
    return (
      <AutomationList
        jobs={visibleJobs}
        repos={repoOptions}
        runs={runs}
        sessions={sessions}
        connectors={tools.connectors}
        now={now}
        arrival={view.arrival}
        on={on}
        onOpenSession={onOpenSession}
        onFlip={flip}
        onOpen={(id) => setView({ kind: 'page', id })}
        onNew={() => setView({ kind: 'new' })}
      />
    );
  }

  return (
    <div className="automations" ref={scroller}>
      {loaded && error && (
        <div className="auto-error auto-stale" role="alert">
          <span className="grow">
            Could not refresh. <span className="t2">{error}</span>
          </span>
          <button type="button" className="btn sm" onClick={retry}>
            Retry
          </button>
        </div>
      )}
      {screen()}
      {tools.dialog}
    </div>
  );
}
