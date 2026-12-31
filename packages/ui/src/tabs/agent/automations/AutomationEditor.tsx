import {
  type AgentBackendInfo,
  type Automation,
  type AutomationInput,
  type AutomationState,
  automationInput,
  type BackendId,
  type Connector,
  type ProviderId,
} from '@aieditor/shared';
import { useCallback, useRef, useState } from 'react';
import { ChoiceRow, Icon, IconButton, Menu, Segmented, useNow } from '../../../design/index.ts';
import { AgentPicker } from '../../../domains/agents/ModelPicker.tsx';
import { lastPickFor, newChatPreset } from '../../../domains/agents/picks.ts';
import { IssueGrant, type SaveGrant } from '../../../domains/automations/IssueGrant.tsx';
import { readyForProvider, setupReady } from '../../../domains/onboarding/logic.ts';
import { TextArea } from '../../../domains/TextArea.tsx';
import { AutomationMode } from './AutomationMode.tsx';
import {
  applyTemplate,
  changeScheduleKind,
  draftNextTime,
  issueSource,
  NOTIFICATIONS,
  sourceAvailable,
  sourceName,
  sources,
  stepHours,
  supportedMode,
  templates,
  WEEKDAYS,
} from './model.ts';
import { Cap, Identity, Meta, Pick, Upcoming } from './parts.tsx';

const SCHEDULES = [
  { value: 'interval', label: 'Interval' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
] as const;

const notifyOptions = ['findings', 'always', 'never'] as const;
const sourceOptions = Object.keys(sources) as Source['kind'][];

type Schedule = AutomationInput['schedule'];
type Source = AutomationInput['source'];

function TemplateMenu({ onPick }: { onPick: (template: (typeof templates)[number]) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => {
    setOpen(false);
    ref.current?.focus();
  }, []);
  return (
    <>
      <button
        ref={ref}
        type="button"
        className="btn ghost sm auto-template"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="layers" size="s" />
        Templates
      </button>
      {open && (
        <Menu
          anchor={ref.current}
          align="right"
          onClose={close}
          items={templates.map((template) => ({
            label: template.name,
            icon: sources[template.source.kind].icon,
            run: () => onPick(template),
          }))}
        />
      )}
    </>
  );
}

function EditorSchedule({
  source,
  accessError,
  existing,
  schedule,
  enabled,
  allowed,
  onChange,
}: {
  existing: Automation | undefined;
  accessError: string | null;
  source: Source;
  schedule: Schedule;
  enabled: boolean;
  allowed: boolean | undefined;
  onChange: (schedule: Schedule) => void;
}) {
  const now = useNow(30_000);
  return (
    <section className="auto-tile">
      <Cap action={<Icon name="clock" />}>Schedule</Cap>
      <Segmented
        size="navigation"
        value={schedule.kind}
        ariaLabel="Schedule frequency"
        options={SCHEDULES}
        onChange={(kind) => onChange(changeScheduleKind(schedule, kind))}
      />
      <div className="auto-when">
        {schedule.kind === 'interval' ? (
          <>
            Every
            <div className="auto-step">
              <button
                type="button"
                className="btn ghost icon sm"
                aria-label="Decrease hours"
                disabled={schedule.hours === 1}
                onClick={() => onChange({ ...schedule, hours: stepHours(schedule.hours, -1) })}
              >
                −
              </button>
              <input
                required
                aria-label="Hours"
                type="number"
                min={1}
                max={720}
                value={schedule.hours || ''}
                onChange={(e) => onChange({ ...schedule, hours: Number(e.target.value) })}
              />
              <IconButton
                icon="plus"
                label="Increase hours"
                ghost
                size="s"
                disabled={schedule.hours === 720}
                onClick={() => onChange({ ...schedule, hours: stepHours(schedule.hours, 1) })}
              />
            </div>
            {schedule.hours === 1 ? 'hour' : 'hours'}
          </>
        ) : (
          <>
            {schedule.kind === 'daily' && 'At'}
            {schedule.kind === 'weekly' && (
              <Pick
                aria-label="Weekday"
                value={schedule.day}
                onChange={(e) => onChange({ ...schedule, day: Number(e.target.value) })}
              >
                {WEEKDAYS.map((day, index) => (
                  <option key={day} value={index + 1}>
                    {day}
                  </option>
                ))}
              </Pick>
            )}
            {schedule.kind === 'monthly' && (
              <>
                Day
                <Pick
                  aria-label="Day of month"
                  value={schedule.day}
                  onChange={(e) => onChange({ ...schedule, day: Number(e.target.value) })}
                >
                  {Array.from({ length: 28 }, (_, index) => index + 1).map((day) => (
                    <option key={day}>{day}</option>
                  ))}
                </Pick>
              </>
            )}
            <input
              required
              type="time"
              aria-label="Time"
              value={schedule.time}
              onChange={(e) => onChange({ ...schedule, time: e.target.value })}
            />
          </>
        )}
      </div>
      {allowed === undefined ? (
        <div className="auto-upcoming" role="status">
          {accessError ? 'Access unavailable' : 'Checking access…'}
        </div>
      ) : !allowed ? (
        <div className="auto-upcoming" role="status">
          {source.kind === 'github'
            ? 'Enable GitHub issue reads under Input'
            : source.kind === 'sentry'
              ? 'Connect Sentry under Input'
              : 'Choose an available connection under Input'}
        </div>
      ) : (
        <Upcoming on={enabled} allowed={allowed} next={draftNextTime(schedule, now, existing)} now={now} />
      )}
      <p className="sm t2 m0">Each run starts a session in this repository and uses your plan.</p>
    </section>
  );
}

function EditorSource({
  source,
  allowed,
  grant,
  busy,
  connectors,
  onChange,
  onAccess,
  onIntegrations,
}: {
  source: Source;
  allowed: boolean | undefined;
  /** The shared issue-read grant; `undefined` while the first answer has not arrived. */
  grant: boolean | null | undefined;
  busy: boolean;
  connectors: string[];
  onChange: (source: Source) => void;
  onAccess: SaveGrant;
  onIntegrations: (name?: string) => void;
}) {
  const names =
    source.kind === 'mcp' && source.name ? [...new Set([...connectors, source.name])] : connectors;
  return (
    <section className="auto-tile auto-settings">
      <Cap>Input</Cap>
      <Meta icon="link" label="Integration">
        <Pick
          aria-label="Integration"
          value={source.kind}
          onChange={(e) => {
            const kind = e.target.value as Source['kind'];
            if (kind === 'none') onChange({ kind });
            else if (kind === 'mcp') onChange({ kind, name: connectors.length === 1 ? connectors[0]! : '' });
            else onChange({ kind, project: '' });
          }}
        >
          {sourceOptions.map((kind) => (
            <option key={kind} value={kind}>
              {sources[kind].label}
            </option>
          ))}
        </Pick>
      </Meta>
      {issueSource(source) && (
        <Meta icon="read" label={sources[source.kind].field}>
          <input
            required
            aria-label={sources[source.kind].field}
            placeholder={sources[source.kind].placeholder}
            maxLength={201}
            value={source.project}
            onChange={(e) => onChange({ ...source, project: e.target.value })}
          />
        </Meta>
      )}
      {source.kind === 'mcp' && (
        <Meta icon="link" label="Connection">
          <Pick
            aria-label="Connection"
            required
            value={source.name}
            onChange={(e) => onChange({ kind: 'mcp', name: e.target.value })}
          >
            <option value="">Choose connection</option>
            {names.map((name) => (
              <option key={name} value={name}>
                {sourceName({ kind: 'mcp', name })}
              </option>
            ))}
          </Pick>
        </Meta>
      )}
      {issueSource(source) ? (
        <Meta icon="link" label="Issue reads for all automations">
          <IssueGrant service={source.kind} granted={grant} disabled={busy} setAccess={onAccess} />
        </Meta>
      ) : (
        allowed === false && (
          <div className="auto-access">
            {source.kind === 'mcp' && !source.name ? 'Choose an MCP connection' : 'Access off'}
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => onIntegrations(source.kind === 'mcp' ? source.name || undefined : undefined)}
            >
              Manage access
            </button>
          </div>
        )
      )}
    </section>
  );
}

export function AutomationEditor({
  agents = null,
  startingDraft,
  existing,
  repos,
  connectors,
  installed,
  access,
  accessError,
  onRetry,
  onAccess,
  busy,
  saving,
  onCancel,
  onSave,
  onIntegrations,
}: {
  agents?: AgentBackendInfo[] | null;
  startingDraft: AutomationInput;
  existing: Automation | undefined;
  repos: { id: string; label: string }[];
  connectors: string[];
  installed?: readonly Pick<Connector, 'name' | 'url'>[] | undefined;
  access: AutomationState['access'] | undefined;
  accessError: string | null;
  onRetry: () => void;
  /** Writes the shared issue-read grant; the screen that reads the automations data owns it. */
  onAccess: SaveGrant;
  busy: boolean;
  saving: boolean;
  onCancel: () => void;
  onSave: (draft: AutomationInput) => void;
  onIntegrations: (name?: string) => void;
}) {
  const [draft, setDraft] = useState(startingDraft);
  const available = agents?.filter(setupReady) ?? null;
  const [backends, setBackends] = useState<Partial<Record<ProviderId, BackendId>>>({});
  const infoFor = (p: ProviderId) =>
    readyForProvider(
      available ?? [],
      p,
      backends[p] ?? (p === draft.provider ? draft.backend : undefined) ?? lastPickFor(p).backend,
    );
  const [problem, setProblem] = useState('');
  const update = (patch: Partial<AutomationInput>) => {
    setProblem('');
    setDraft((current) => ({ ...current, ...patch }));
  };
  const repoId = repos.some((repo) => repo.id === draft.repoId) ? draft.repoId : '';
  const allowed = access && sourceAvailable(draft.source, access);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !allowed || !repoId) return;
        const parsed = automationInput.safeParse(draft);
        if (parsed.success) onSave(parsed.data);
        else {
          const field = parsed.error.issues[0]?.path[0];
          if (field === 'name') setProblem('Enter an automation name.');
          else if (field === 'prompt') setProblem('Enter a prompt.');
          else if (field === 'source' && issueSource(draft.source))
            setProblem(`Use the format ${sources[draft.source.kind].placeholder}.`);
          else setProblem('Check the schedule settings.');
        }
      }}
    >
      <div className="auto-toolbar">
        <span className="auto-crumb">
          Automations &nbsp;/&nbsp; <b>{existing ? 'Edit' : 'New'}</b>
        </span>
        <div className="auto-actions">
          <button type="button" className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn pri" disabled={busy || !allowed || !repoId} aria-busy={saving}>
            {saving ? 'Saving…' : existing ? 'Save changes' : 'Create'}
          </button>
        </div>
      </div>
      {accessError && (
        <div className="auto-form-error" role="alert">
          Could not check access. {accessError}{' '}
          <button type="button" className="btn sm" onClick={onRetry}>
            Retry
          </button>
        </div>
      )}
      {problem && (
        <p className="auto-form-error" role="alert">
          {problem}
        </p>
      )}
      <fieldset className="auto-editor-fields" disabled={saving}>
        <Identity
          source={draft.source}
          name={
            <input
              className="auto-name"
              required
              maxLength={100}
              aria-label="Name"
              placeholder="Automation name"
              value={draft.name}
              onChange={(e) => update({ name: e.target.value })}
            />
          }
          repo={
            <Pick
              aria-label="Repository"
              required
              value={repoId}
              onChange={(e) => update({ repoId: e.target.value })}
            >
              <option value="" disabled>
                Choose repository
              </option>
              {repos.map((repo) => (
                <option key={repo.id} value={repo.id}>
                  {repo.label}
                </option>
              ))}
            </Pick>
          }
        />
        <div className="auto-columns">
          <div className="auto-stack">
            <section className="auto-tile auto-writer">
              <Cap
                action={
                  !existing && (
                    <TemplateMenu
                      onPick={(template) => {
                        setProblem('');
                        setDraft((current) => applyTemplate(current, template, connectors, installed));
                      }}
                    />
                  )
                }
              >
                Prompt
              </Cap>
              <TextArea
                required
                maxLength={16000}
                rows={6}
                placeholder="What should the agent do?"
                aria-label="Prompt"
                value={draft.prompt}
                onChange={(e) => update({ prompt: e.target.value })}
              />
              <div className="auto-writerbar">
                <AgentPicker
                  agents={available}
                  provider={draft.provider}
                  model={draft.model}
                  infoFor={infoFor}
                  onBackend={(p, backend) => {
                    if (backend === infoFor(p)?.backend) {
                      if (p === draft.provider && draft.backend !== backend) update({ backend });
                      return;
                    }
                    setBackends((current) => ({ ...current, [p]: backend }));
                    if (p === draft.provider)
                      update({
                        backend,
                        model: undefined,
                        effort: undefined,
                        mode: supportedMode(
                          draft.mode,
                          available?.find((a) => a.backend === backend),
                        ),
                      });
                  }}
                  onPick={(p, model) =>
                    update({
                      ...newChatPreset(p, model, infoFor(p)),
                      mode: supportedMode(draft.mode, infoFor(p)),
                    })
                  }
                  effort={{
                    value: draft.effort,
                    onChange: (effort) => update({ effort, backend: infoFor(draft.provider)?.backend }),
                  }}
                />
                <AutomationMode
                  name={draft.name}
                  provider={draft.provider}
                  info={infoFor(draft.provider)}
                  mode={draft.mode}
                  onChange={(mode) => update({ mode })}
                />
              </div>
            </section>
            <EditorSource
              source={draft.source}
              allowed={allowed}
              grant={allowed ?? (accessError ? null : undefined)}
              busy={busy}
              connectors={connectors}
              onChange={(source) =>
                update({
                  source,
                  notify: !issueSource(source) && draft.notify === 'findings' ? 'always' : draft.notify,
                })
              }
              onAccess={onAccess}
              onIntegrations={onIntegrations}
            />
          </div>
          <div className="auto-stack">
            <EditorSchedule
              source={draft.source}
              accessError={accessError}
              existing={existing}
              schedule={draft.schedule}
              enabled={draft.enabled}
              allowed={allowed}
              onChange={(schedule) => update({ schedule })}
            />
            <section className="auto-tile auto-settings">
              <Cap>Notifications</Cap>
              <div className="auto-notify" role="radiogroup" aria-label="Notifications">
                {notifyOptions
                  .filter((option) => option !== 'findings' || issueSource(draft.source))
                  .map((notify) => (
                    <ChoiceRow
                      key={notify}
                      label={NOTIFICATIONS[notify]}
                      on={draft.notify === notify}
                      onClick={() => update({ notify })}
                    />
                  ))}
              </div>
            </section>
          </div>
        </div>
      </fieldset>
    </form>
  );
}
