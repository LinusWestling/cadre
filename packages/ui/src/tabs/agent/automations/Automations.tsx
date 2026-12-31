import type { AgentBackendInfo, Automation, AutomationInput, AutomationRun } from '@aieditor/shared';
import { useLayoutEffect, useRef, useState } from 'react';
import { ConfirmModal, Empty, Icon, IconButton, Segmented, Toggle, useNow } from '../../../design/index.ts';
import { useAutomations } from '../../../domains/automations/data.ts';
import { useConnectors } from '../../../domains/connectors/data.ts';
import { useApp } from '../../../state/app.tsx';
import { AutomationDetail, AutomationRunView } from './AutomationDetail.tsx';
import { AutomationEditor } from './AutomationEditor.tsx';
import {
  automationDraft,
  automationFields,
  cadence,
  canContinue,
  currentRepoId,
  finishOnOrigin,
  inVisibleRepos,
  runTitle,
  sourceAvailable,
} from './model.ts';
import { Back, Cap, Pick, RunRows, SourceMark } from './parts.tsx';
import './automations.css';

type List = { kind: 'list'; tab: 'scheduled' | 'runs' };
type Detail = { kind: 'detail'; id: string; back: List };
type Run = { kind: 'run'; id: string; back: List | Detail };
type Edit = { kind: 'edit'; draft: AutomationInput; existing?: Automation; back: List | Detail | Run };
type Screen = List | Detail | Run | Edit;

function listScreen(screen: List | Detail | Run): List {
  return screen.kind === 'list' ? screen : listScreen(screen.back);
}

const TABS = [
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'runs', label: 'Runs' },
] as const;

export function Automations({
  agents = null,
  initial,
  onContinue,
  onOpenSession,
  onIntegrations,
}: {
  agents?: AgentBackendInfo[] | null;
  initial?: Partial<AutomationInput>;
  onContinue: (run: AutomationRun) => void;
  onOpenSession: (id: string) => void;
  onIntegrations: (name?: string) => void;
}) {
  const {
    jobs,
    runs,
    access,
    loaded,
    loading,
    confirmed,
    error,
    retry,
    busy,
    save,
    remove,
    preview,
    setAccess,
  } = useAutomations();
  // A refresh keeps what is shown; writes wait until the daemon has confirmed it again.
  const blocked = busy || !confirmed;
  const { repos, repo, labelOf } = useApp();
  const { connectors } = useConnectors();
  const visibleRepos = repos.filter((r) => !r.hidden);
  const repoOptions = visibleRepos.map((r) => ({ id: r.id, label: labelOf(r) }));
  const visibleJobs = inVisibleRepos(jobs, visibleRepos, (job) => job.repoId);
  const visibleRuns = inVisibleRepos(runs, visibleRepos, (run) => run.job.repoId).sort((a, b) => b.at - a.at);
  const connectorNames = [
    ...new Set([...(connectors ?? []).filter((c) => !c.plugin).map((c) => c.name), ...access.mcp]),
  ];
  const [screen, setScreen] = useState<Screen>(() => {
    const back: List = { kind: 'list', tab: 'scheduled' };
    return initial
      ? {
          kind: 'edit',
          back,
          draft: automationDraft(
            initial.repoId
              ? (visibleRepos.find((r) => r.id === initial.repoId)?.id ?? '')
              : currentRepoId(visibleRepos, repo?.id),
            initial,
          ),
        }
      : back;
  });
  const [requestedRepo, setRequestedRepo] = useState('');
  const [deleting, setDeleting] = useState<Automation>();
  const [pending, setPending] = useState<{ screen: Screen; kind: 'save' | 'preview' }>();
  const filter = visibleRepos.some((r) => r.id === requestedRepo) ? requestedRepo : '';
  const scroller = useRef<HTMLDivElement>(null);
  const now = useNow(30_000, screen.kind !== 'edit');

  // biome-ignore lint/correctness/useExhaustiveDependencies: restart scrolling on navigation
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [screen]);

  const go = (next: Screen) => {
    setDeleting(undefined);
    // A return to the same route starts a new visit. The previous request may still finish.
    setScreen({ ...next });
  };
  const settle = (origin: Screen, next: Screen) => {
    setScreen((current) => finishOnOrigin(current, origin, next));
  };
  const edit = (back: List | Detail | Run, job?: Automation) =>
    go({
      kind: 'edit',
      draft: job ? automationFields(job) : automationDraft(currentRepoId(visibleRepos, filter, repo?.id)),
      existing: job,
      back,
    });
  const manageAccess = (name?: string) =>
    onIntegrations(name && connectors?.some((c) => !c.plugin && c.name === name) ? name : undefined);
  const continueRun = (run: AutomationRun) => {
    if (canContinue(run, access) && visibleRepos.some((r) => r.id === run.job.repoId)) onContinue(run);
  };
  const toggle = (job: Automation, enabled: boolean) => {
    void save({ ...automationFields(job), enabled }, job);
  };
  const missing = (back: List | Detail | Run, name: string) => (
    <>
      <div className="auto-toolbar">
        <Back onClick={() => go(back)}>Automations</Back>
      </div>
      <Empty icon="clock" title={loading ? 'Loading…' : (error ?? name)}>
        {error && !loading && (!loaded || screen.kind === 'edit') && (
          <button type="button" className="btn sm" onClick={retry}>
            Retry
          </button>
        )}
      </Empty>
    </>
  );

  function renderEdit(origin: Edit) {
    if (origin.existing && !visibleJobs.some((job) => job.id === origin.existing?.id)) {
      return missing(origin.back, 'Automation unavailable');
    }
    return (
      <AutomationEditor
        agents={agents}
        existing={visibleJobs.find((job) => job.id === origin.existing?.id)}
        startingDraft={origin.draft}
        repos={repoOptions}
        connectors={connectorNames}
        installed={connectors}
        access={loaded ? access : undefined}
        accessError={error}
        onRetry={retry}
        onAccess={setAccess}
        busy={blocked}
        saving={pending?.screen === origin && pending.kind === 'save'}
        onCancel={() => go(origin.back)}
        onIntegrations={manageAccess}
        onSave={async (draft) => {
          setPending({ screen: origin, kind: 'save' });
          try {
            const saved = await save(draft, origin.existing);
            if (saved) {
              settle(origin, { kind: 'detail', id: saved.id, back: listScreen(origin.back) });
            }
          } finally {
            setPending(undefined);
          }
        }}
      />
    );
  }

  function renderDetail(origin: Detail) {
    const job = visibleJobs.find(({ id }) => id === origin.id);
    const repository = repoOptions.find(({ id }) => id === job?.repoId);
    if (!job || !repository) return missing(origin.back, 'Automation unavailable');

    return (
      <>
        <AutomationDetail
          job={job}
          repo={repository.label}
          runs={visibleRuns.filter((run) => run.job.id === job.id)}
          now={now}
          access={access}
          allowed={sourceAvailable(job.source, access)}
          busy={blocked}
          previewing={pending?.screen === origin && pending.kind === 'preview'}
          onBack={() => go(origin.back)}
          onEdit={() => edit(origin, job)}
          onPreview={async () => {
            setPending({ screen: origin, kind: 'preview' });
            try {
              const run = await preview(job);
              if (run) settle(origin, { kind: 'run', id: run.id, back: origin });
            } finally {
              setPending(undefined);
            }
          }}
          onToggle={(enabled) => toggle(job, enabled)}
          onRemove={() => setDeleting(job)}
          onOpenRun={(run) => go({ kind: 'run', id: run.id, back: origin })}
          onContinue={continueRun}
          onOpenSession={onOpenSession}
          onIntegrations={() => manageAccess(job.source.kind === 'mcp' ? job.source.name : undefined)}
        />
        {deleting?.id === job.id && (
          <ConfirmModal
            title="Delete automation?"
            body={
              <>
                Delete <strong>{deleting.name}</strong> and its run history?
              </>
            }
            confirmLabel="Delete automation"
            danger
            glyph="trash"
            busy={busy}
            confirmDisabled={!confirmed}
            onCancel={() => setDeleting(undefined)}
            onConfirm={async () => {
              if (await remove(deleting)) {
                setDeleting((current) => (current === deleting ? undefined : current));
                settle(origin, origin.back);
              }
            }}
          />
        )}
      </>
    );
  }

  function renderRun(origin: Run) {
    const run = visibleRuns.find(({ id }) => id === origin.id);
    if (!run) return missing(listScreen(origin.back), 'Run unavailable');
    const job = visibleJobs.find(({ id }) => id === run.job.id);
    const back = origin.back.kind === 'detail' && !job ? origin.back.back : origin.back;
    return (
      <AutomationRunView
        run={run}
        now={now}
        access={access}
        onBack={() => go(back)}
        onEdit={job ? () => edit(origin, job) : undefined}
        onContinue={() => continueRun(run)}
        onOpenSession={onOpenSession}
        onIntegrations={() => manageAccess(run.job.source.kind === 'mcp' ? run.job.source.name : undefined)}
      />
    );
  }

  function renderList(origin: List) {
    const filteredRuns = visibleRuns.filter((run) => !filter || run.job.repoId === filter);
    const scope = filter ? repoOptions.filter((r) => r.id === filter) : repoOptions;
    const groups = scope
      .map((r) => ({ ...r, jobs: visibleJobs.filter((job) => job.repoId === r.id) }))
      .filter((r) => r.jobs.length > 0);
    const lastRuns = new Map<string, AutomationRun>();
    for (const run of visibleRuns) {
      if (!lastRuns.has(run.job.id)) lastRuns.set(run.job.id, run);
    }
    return (
      <>
        <div className="auto-title">
          <h1>Automations</h1>
          <button type="button" className="btn pri" onClick={() => edit(origin)}>
            <Icon name="plus" />
            New automation
          </button>
        </div>
        <div className="auto-nav">
          <Segmented
            ariaLabel="Automation view"
            value={origin.tab}
            options={TABS}
            onChange={(tab) => go({ kind: 'list', tab })}
          />
          <Pick aria-label="Repository" value={filter} onChange={(e) => setRequestedRepo(e.target.value)}>
            <option value="">All repositories</option>
            {repoOptions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </Pick>
        </div>
        {!loaded ? (
          <Empty icon="clock" title={loading ? 'Loading…' : undefined}>
            {error && (
              <>
                <span role="alert">{error}</span>
                <button type="button" className="btn sm" onClick={retry}>
                  Retry
                </button>
              </>
            )}
          </Empty>
        ) : origin.tab === 'runs' ? (
          <div className="auto-runs">
            <RunRows
              runs={filteredRuns}
              now={now}
              showJob
              onOpen={(run) => go({ kind: 'run', id: run.id, back: origin })}
            />
          </div>
        ) : groups.length === 0 ? (
          <Empty icon="clock" title={visibleRepos.length ? 'No automations yet' : 'No repositories'} />
        ) : (
          groups.map((r) => (
            <section className="auto-group" key={r.id}>
              <Cap>
                <Icon name="read" />
                {r.label}
              </Cap>
              <div className="auto-records">
                {r.jobs.map((job) => {
                  const allowed = sourceAvailable(job.source, access);
                  const last = lastRuns.get(job.id);
                  return (
                    <div className="auto-job" key={job.id}>
                      <button
                        className="bare auto-jobname"
                        type="button"
                        onClick={() => go({ kind: 'detail', id: job.id, back: origin })}
                      >
                        <SourceMark source={job.source} />
                        <span className="grow">
                          <b>{job.name}</b>
                          <small>
                            {!allowed
                              ? 'Access off'
                              : !job.enabled
                                ? 'Paused'
                                : last
                                  ? runTitle(last)
                                  : 'No runs yet'}
                          </small>
                        </span>
                        <span className="auto-frequency">{cadence(job.schedule)}</span>
                      </button>
                      <IconButton
                        icon="edit"
                        label={`Edit ${job.name}`}
                        ghost
                        onClick={() => edit(origin, job)}
                      />
                      <Toggle
                        label={`Enable ${job.name}`}
                        on={job.enabled}
                        disabled={blocked || (!allowed && !job.enabled)}
                        onChange={(on) => toggle(job, on)}
                      />
                    </div>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </>
    );
  }

  return (
    <div className="automations" ref={scroller}>
      <div className="auto-wrap">
        {loaded && error && screen.kind !== 'edit' && (
          <div className="auto-form-error" role="alert">
            Could not refresh automations. {error}{' '}
            <button type="button" className="btn sm" onClick={retry}>
              Retry
            </button>
          </div>
        )}
        {screen.kind === 'edit' && renderEdit(screen)}
        {screen.kind === 'detail' && renderDetail(screen)}
        {screen.kind === 'run' && renderRun(screen)}
        {screen.kind === 'list' && renderList(screen)}
      </div>
    </div>
  );
}
