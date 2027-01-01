import type { AgentBackendInfo, Automation, AutomationRun, SessionSummary } from '@aieditor/shared';
import { useState } from 'react';
import { ConfirmModal, Icon, IconButton, Toggle } from '../../../design/index.ts';
import { toolNeeds } from '../../../domains/connectors/tools.ts';
import { type Draft, displayTime, draftNextTime, runStatus, untilTime } from './model.ts';
import { PromptBox } from './PromptBox.tsx';
import { NotSaved, StatusMark } from './parts.tsx';
import type { useToolSetup } from './useToolSetup.tsx';
import { When } from './When.tsx';

/** What every editor of an automation needs. */
export interface Editing {
  draft: Draft;
  onChange: (next: (draft: Draft) => Draft) => void;
  agents: AgentBackendInfo[] | null;
  repos: readonly { id: string; label: string }[];
  tools: ReturnType<typeof useToolSetup>;
  now: number;
  busy: boolean;
  error: string | null;
}

/** One automation, new or existing: what it says is what can be changed. */
export function AutomationPage({
  draft,
  onChange,
  agents,
  repos,
  tools,
  now,
  busy,
  error,
  onSubmit,
  onBack,
  existing,
}: Editing & {
  onSubmit: () => void;
  onBack: () => void;
  existing?: {
    job: Automation;
    on: boolean;
    onFlip: (enabled: boolean) => void;
    dirty: boolean;
    onDiscard: () => void;
    runs: readonly AutomationRun[];
    sessions: readonly SessionSummary[];
    onRun: () => void;
    onOpenSession: (id: string) => void;
    removing: boolean;
    onRemove: () => Promise<void>;
  };
}) {
  const [deleting, setDeleting] = useState(false);
  const next = existing && !existing.on ? null : draftNextTime(draft.schedule, now, existing?.job);
  return (
    <form
      className="auto-wrap auto-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) onSubmit();
      }}
    >
      <div className="auto-head">
        <button type="button" className="btn ghost auto-back" disabled={busy} onClick={onBack}>
          <Icon name="cl" />
          Automations
        </button>
        <span className="sp" />
        {existing ? (
          <>
            <IconButton icon="trash" label="Delete automation" ghost onClick={() => setDeleting(true)} />
            <button
              type="button"
              className="btn"
              disabled={existing.dirty}
              title={existing.dirty ? 'Save your changes first' : undefined}
              onClick={existing.onRun}
            >
              <Icon name="play" size="s" />
              Run now
            </button>
            <Toggle label="On" on={existing.on} onChange={existing.onFlip} />
          </>
        ) : (
          <button type="submit" className="btn pri" aria-busy={busy} disabled={busy}>
            {busy ? 'Creating…' : 'Create'}
          </button>
        )}
      </div>
      <input
        className="auto-name"
        aria-label="Name"
        placeholder="Name"
        maxLength={100}
        value={draft.name}
        onChange={(e) => {
          const name = e.currentTarget.value;
          onChange((d) => ({ ...d, name }));
        }}
      />
      <PromptBox draft={draft} agents={agents} repos={repos} tools={tools} onChange={onChange} />
      <div className="auto-when">
        <When schedule={draft.schedule} onChange={(schedule) => onChange((d) => ({ ...d, schedule }))} />
        <span className="auto-next">
          {existing && !existing.on ? 'Paused' : next && `${displayTime(next, now)}, ${untilTime(next, now)}`}
        </span>
      </div>
      {error && !busy && (
        <NotSaved reason={error} onRetry={onSubmit}>
          {existing ? 'Not saved. Your changes are still here.' : 'Not created. Your text is still here.'}
        </NotSaved>
      )}
      {existing?.dirty && (
        <div className="auto-dirty">
          <span className="grow">Unsaved changes</span>
          <button type="button" className="btn ghost sm" disabled={busy} onClick={existing.onDiscard}>
            Discard
          </button>
          <button type="submit" className="btn pri sm" aria-busy={busy} disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      )}
      {existing && existing.runs.length > 0 && (
        <section aria-label="Runs">
          <h2>Runs</h2>
          <div className="auto-rows">
            {existing.runs.map((run) => {
              const status = runStatus(run, existing.sessions);
              const { sessionId } = status;
              const details = (
                <>
                  <StatusMark status={status} />
                  <small>
                    {displayTime(run.at, now)}
                    {run.problem && ` · ${run.problem}`}
                  </small>
                </>
              );
              return sessionId ? (
                <button
                  key={run.id}
                  type="button"
                  className="bare auto-row auto-run"
                  onClick={() => existing.onOpenSession(sessionId)}
                >
                  {details}
                  {status.tone === 'warn' ? (
                    <span className="btn sm">Review</span>
                  ) : (
                    <Icon name="cr" size="s" />
                  )}
                </button>
              ) : (
                <div key={run.id} className="auto-row auto-run">
                  {details}
                  {run.status === 'failed' && (
                    <button
                      type="button"
                      className="btn sm"
                      disabled={existing.dirty}
                      onClick={existing.onRun}
                    >
                      {toolNeeds(existing.job.integration, tools.connectors) ? 'Fix' : 'Run again'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {deleting && existing && (
        <ConfirmModal
          title={`Delete ${existing.job.name}?`}
          body="Its sessions stay."
          confirmLabel="Delete"
          danger
          glyph="trash"
          busy={existing.removing}
          onCancel={() => setDeleting(false)}
          onConfirm={() => void existing.onRemove()}
        />
      )}
    </form>
  );
}
