import { PROVIDERS, type ProviderId, type SpawnRequest } from '@aieditor/shared';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { attempt, useAction } from '../../../api/action.ts';
import { Checkbox, Toggle } from '../../../design/controls.tsx';
import { Avatar, Icon } from '../../../design/Icon.tsx';
import { PortalPopover } from '../../../design/Popover.tsx';
import { Sheet } from '../../../design/Sheet.tsx';
import { useApp } from '../../../state/app.tsx';
import './hub.css';
import { AgentChoices } from '../../agents/AgentChoices.tsx';
import { useAgentList, useModels } from '../../agents/data.ts';
import { draftBackend } from '../../agents/picks.ts';
import type { AgentRole } from '../../agents/suggestions.ts';
import { agentParts } from '../list.ts';

/**
 * Spawn approval card (ag-spawn, ag-spawn-kimi, ag-auto limit card). The hub daemon holds the
 * request; nothing starts until this card says so (D24). Agent, model, task and workspace are
 * editable before approving. The task was written by an agent: shown as plain text, never HTML.
 * `phone` lays the same card out for 375 px (W5 mounts it in the phone chat).
 */
export function SpawnCard({ req, phone }: { req: SpawnRequest; phone?: boolean }) {
  const { api, toast } = useApp();
  const [provider, setProvider] = useState<ProviderId>(req.provider);
  const [picks, setPicks] = useState<Partial<Record<ProviderId, { model: string; effort: string }>>>({
    [req.provider]: { model: req.model ?? '', effort: req.effort ?? '' },
  });
  const { model = '', effort = '' } = picks[provider] ?? {};
  const { agents } = useAgentList();
  const infoFor = (p: ProviderId) => draftBackend(p, agents, undefined);
  const info = infoFor(provider);
  const models = useModels(info);
  const levels = info?.efforts ?? [];
  const [task, setTask] = useState(req.task);
  const [ownWorktree, setOwnWorktree] = useState(req.worktree === 'new');
  const [autoDelegate, setAutoDelegate] = useState(!!req.parentAutoDelegate);
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  const role = useState<AgentRole>('Build');
  const [picking, setPicking] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const closePicker = () => {
    setPicking(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const choices = (
    <AgentChoices
      focusOnOpen={!phone}
      role={role}
      agents={agents}
      infoFor={infoFor}
      selected={provider}
      onChoose={(p) => {
        setProvider(p);
        closePicker();
      }}
    />
  );

  useEffect(() => setAutoDelegate(!!req.parentAutoDelegate), [req.parentAutoDelegate]);

  const [respond, busy] = useAction((approve: boolean, extra: { note?: string; queue?: boolean } = {}) =>
    api.call('hub.spawn.respond', {
      requestId: req.id,
      approve,
      ...(approve
        ? {
            provider,
            model: model.trim(),
            effort: levels.includes(effort) ? effort : '',
            worktree: ownWorktree ? ('new' as const) : ('parent' as const),
            ...(task !== req.task ? { task } : {}),
          }
        : {}),
      ...extra,
    }),
  );
  const toggleAuto = async () => {
    const next = !autoDelegate;
    setAutoDelegate(next);
    const r = await attempt(
      () => api.call('hub.autoDelegate.set', { sessionId: req.parentSessionId, enabled: next }),
      toast,
    );
    if (!r.ok) setAutoDelegate(!next);
  };

  const parent = req.parentProvider ? PROVIDERS[req.parentProvider].label : 'An agent';
  const kimi = provider === 'kimi';
  const limit = req.limitReached === true;
  const queued = req.state === 'queued';
  const running = req.runningChildren ?? 0;
  const maxKids = req.maxRunningChildren ?? 4;
  const maxDepth = req.maxDepth ?? 2;
  const footer = `${running} of ${maxKids} children · depth ${req.depth} of ${maxDepth}`;
  // The phone stacks caption over control.
  const field = phone ? 'field one' : 'field';

  if (limit && !queued && provider === req.provider && (!kimi || req.hardLimit)) {
    // ag-auto: auto-delegate never goes past the limit; the human decides.
    return (
      <div className="tc ask" data-testid="spawn-card" data-variant="limit">
        <div className="h">
          <span className="dot wait" />
          <span className="ttl">
            {req.reason ?? `Limit reached: ${running} of ${maxKids} children running`}
          </span>
          <span className="sp" />
          <span className="chip mono">hub.spawn_session</span>
        </div>
        <div className="bd stack gap-3">
          <div className="sm">
            {parent} asked to start{' '}
            <b>
              {PROVIDERS[provider].label} · “{req.title}”
            </b>
            . Auto-delegate never goes past the limit.
          </div>
          <TaskQuote text={req.task} />
          <div className="acts">
            <button
              type="button"
              className="btn pri"
              disabled={busy}
              onClick={() => respond(true, { queue: true })}
            >
              Queue until a slot opens
            </button>
            {!req.hardLimit && (
              <button type="button" className="btn" disabled={busy} onClick={() => respond(true)}>
                Start anyway, this once
              </button>
            )}
            <button type="button" className="btn ghost" disabled={busy} onClick={() => respond(false)}>
              Deny
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="tc ask"
      data-testid="spawn-card"
      data-variant={kimi ? 'kimi' : queued ? 'queued' : 'spawn'}
    >
      <div className="h">
        <span className="dot wait" />
        <span className="ttl ell">
          {queued
            ? `Queued: “${req.title}” starts when a child finishes`
            : kimi
              ? `${parent} wants to start a Kimi Code session`
              : `${parent} wants to start a new session`}
        </span>
        <span className="sp" />
        {req.parentAutoDelegate && !phone && (
          <span className="chip ac">
            <Icon name="hub" size="s" />
            auto-delegate on
          </span>
        )}
        {!phone && <span className="chip mono">hub.spawn_session</span>}
      </div>
      <div className="bd stack gap-3">
        {kimi && (
          <div className="note-k" data-testid="kimi-note">
            <Icon name="lock" size="s" />
            <span>
              <b>Kimi membership: interactive use only.</b> Spawns of Kimi Code always ask you, even with
              auto-delegate on.
            </span>
          </div>
        )}
        {limit && !queued && !kimi && <div className="note-k">{req.reason}</div>}
        <div className={field}>
          <span className="lbl t2 sm hub-lbl">Agent</span>
          <div className="row wrap">
            <button
              ref={trigger}
              type="button"
              className="pill hub-pill"
              aria-expanded={picking}
              onClick={() => setPicking(!picking)}
              data-testid="spawn-agent"
            >
              <Avatar provider={provider} size="s" />
              {PROVIDERS[provider].label}
              <Icon name="cd" size="s" />
            </button>
            {picking &&
              (phone ? (
                createPortal(
                  <Sheet title="Choose an agent" onClose={closePicker}>
                    {choices}
                  </Sheet>,
                  trigger.current?.closest('.phone.app') ?? document.body,
                )
              ) : (
                <PortalPopover anchor={trigger.current} width={320} fit={440} onClose={closePicker}>
                  {choices}
                </PortalPopover>
              ))}
            <select
              className="in hub-in hub-model"
              value={model}
              onChange={(e) => setPicks({ ...picks, [provider]: { model: e.target.value, effort } })}
              aria-label="Model"
            >
              <option value="">default model</option>
              {model && !models?.some((m) => m.id === model) && (
                <option value={model}>{agentParts({ provider, model }).model}</option>
              )}
              {models?.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            {levels.length > 0 && (
              <select
                className="in hub-in"
                value={levels.includes(effort) ? effort : ''}
                onChange={(e) => setPicks({ ...picks, [provider]: { model, effort: e.target.value } })}
                aria-label="Effort"
                data-testid="spawn-effort"
              >
                <option value="">effort: default</option>
                {levels.map((l) => (
                  <option key={l} value={l}>
                    effort: {l}
                  </option>
                ))}
              </select>
            )}
            {provider === req.provider && <span className="t3 xs">suggested by {parent}</span>}
          </div>
        </div>
        <div className={field}>
          <span className="lbl t2 sm hub-lbl">Task</span>
          <textarea
            className="in ta"
            value={task}
            rows={phone ? 4 : 3}
            onChange={(e) => setTask(e.target.value)}
            aria-label="Task"
            data-testid="spawn-task"
          />
        </div>
        <div className={field}>
          <span className="lbl t2 sm hub-lbl at-chk">Workspace</span>
          {req.inFolder ? (
            <span className="sm">Same folder as the parent</span>
          ) : (
            // biome-ignore lint/a11y/noLabelWithoutControl: the Checkbox inside is the control (a button)
            <label className="row sm hub-chk-row">
              <Checkbox on={ownWorktree} onChange={setOwnWorktree} label="Separate worktree" />
              {ownWorktree ? 'Separate worktree' : 'Same folder as the parent'}
              {ownWorktree && (
                <span className="mono t3 ell">
                  {req.worktreeBranch ?? 'wt/…'}
                  {req.baseBranch ? ` ← ${req.baseBranch}` : ''}
                </span>
              )}
            </label>
          )}
        </div>
        {!kimi && !queued && (
          <div className="row hub-auto">
            <Toggle
              on={autoDelegate}
              onChange={() => void toggleAuto()}
              label="Auto-delegate for this session"
            />
            <div>
              <div className="sm b">Auto-delegate for this session</div>
              <div className="t3 xs">
                Skip this card next time · max depth {maxDepth} · max {maxKids} running children
              </div>
            </div>
          </div>
        )}
        {noting && (
          <div className="row">
            <input
              className="in grow"
              placeholder="Why not? The agent sees this note."
              value={note}
              // biome-ignore lint/a11y/noAutofocus: opened by the user's click on "Deny with note…"
              autoFocus
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && respond(false, { note })}
            />
            <button type="button" className="btn" disabled={busy} onClick={() => respond(false, { note })}>
              Send deny
            </button>
          </div>
        )}
        <div className="acts">
          {queued ? (
            <span className="t2 sm">Waiting for a free slot…</span>
          ) : (
            <button
              type="button"
              className="btn pri"
              disabled={busy || !task.trim()}
              onClick={() => respond(true)}
              data-testid="spawn-start"
            >
              Start session
            </button>
          )}
          {kimi && !queued && (
            <button type="button" className="btn" onClick={() => setPicking(true)}>
              Use another agent…
            </button>
          )}
          {!kimi && !noting && !queued && (
            <button type="button" className="btn ghost" onClick={() => setNoting(true)}>
              Deny with note…
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => respond(false)}
            data-testid="spawn-deny"
          >
            {queued ? 'Cancel' : 'Deny'}
          </button>
          <span className="sp" />
          <span className="t3 xs">{footer}</span>
        </div>
      </div>
    </div>
  );
}

/** Agent-written text, shown as quoted data (ARCHITECTURE §4.5). React escapes it; no markdown, no HTML. */
export function TaskQuote({ text, max }: { text: string; max?: number }) {
  const shown = max && text.length > max ? `${text.slice(0, max)}…` : text;
  return (
    <div className="in ta sm hub-quote" data-untrusted="true">
      {shown}
    </div>
  );
}

/** All open spawn cards of one parent session, for the bottom of its chat. */
export function SpawnCards({ requests, phone }: { requests: SpawnRequest[]; phone?: boolean }) {
  return (
    <>
      {requests.map((r) => (
        <SpawnCard key={`${r.id}:${r.state}:${r.limitReached}`} req={r} phone={phone} />
      ))}
    </>
  );
}
