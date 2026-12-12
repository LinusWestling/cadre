import {
  type AgentBackendInfo,
  APP_NAME,
  type BackendId,
  PROVIDERS,
  type ProviderId,
} from '@aieditor/shared';
import { useState } from 'react';
import { Toggle } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Avatar, Icon } from '../../design/Icon.tsx';
import { ConnectButtons, useConnect } from '../../domains/agents/AgentConnect.tsx';
import { useAgentStatus } from '../../domains/agents/data.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { KimiAgentApproval } from '../../domains/settings/KimiAgentApproval.tsx';
import { useUsage } from '../../domains/usage/data.ts';
import { overlays } from '../../state/overlays.ts';
import { NewSessionDefaults } from './NewSessionDefaults.tsx';

const BACKEND: Record<BackendId, { label: string; cmd: string; usage: string }> = {
  'claude-native': {
    label: 'Native · subscription',
    cmd: 'claude',
    usage: 'Usage from Claude Code’s status line',
  },
  'claude-acp': { label: 'ACP · API key', cmd: 'claude-agent-acp', usage: 'Usage as the adapter reports it' },
  'codex-acp': {
    label: 'ACP · codex-acp',
    cmd: 'codex-acp',
    usage: 'Usage from the rate limits Codex reports',
  },
  'antigravity-acp': {
    label: 'Antigravity · Google account',
    cmd: 'agy acp',
    usage: 'Usage not confirmed yet: shown as unknown',
  },
  'gemini-cli-acp': {
    label: 'Gemini CLI · API key / enterprise',
    cmd: 'gemini --acp',
    usage: 'Token counts only, no limits',
  },
  'kimi-acp': { label: 'ACP · kimi acp', cmd: 'kimi acp', usage: 'No usage data reported' },
  'minimax-acp': { label: 'ACP · mcode acp', cmd: 'mcode acp', usage: 'Plan limits and session context' },
};

function loginText(a: AgentBackendInfo | undefined): string {
  if (!a) return 'not checked';
  if (!a.installed) return 'not found on PATH';
  const l = a.login;
  const base =
    l.status === 'signed-in'
      ? 'signed in'
      : l.status === 'expired'
        ? 'login expired'
        : l.status === 'signed-out'
          ? 'not signed in'
          : 'login unknown';
  return [a.version, l.plan, base].filter(Boolean).join(' · ');
}

function BackendRow({
  id,
  info,
  connect,
}: {
  id: BackendId;
  info: AgentBackendInfo | undefined;
  connect: ReturnType<typeof useConnect>;
}) {
  const { settings, patch } = useSettings();
  const [open, setOpen] = useState(false);
  const cfg = settings?.backends[id];
  const enabled = cfg?.enabled ?? true;
  const ok = info?.installed && info.login.status === 'signed-in';
  return (
    <div className="stack gap-1h" data-testid={`backend-${id}`}>
      <div className="row sm" style={{ paddingLeft: 36, flexWrap: 'wrap', rowGap: 6 }}>
        <span className={`chip${ok ? ' ac' : ''}`} style={{ maxWidth: '100%' }}>
          <Dot tone={ok ? 'ok' : 'idle'} />
          {BACKEND[id].label}
        </span>
        <span
          className="xs t3 ell"
          style={{ minWidth: 0, flex: '1 1 160px' }}
          title={`${loginText(info)} · ${BACKEND[id].usage}`}
        >
          {loginText(info)} · {BACKEND[id].usage}
        </span>
        <span className="row" style={{ marginLeft: 'auto', flex: 'none' }}>
          <ConnectButtons info={info} connect={connect} />
          <button
            type="button"
            className="btn sm ghost"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
          >
            Options
          </button>
          <Toggle
            on={enabled}
            label={`Use ${BACKEND[id].label}`}
            onChange={(on) => void patch({ backends: { [id]: { ...(cfg ?? {}), enabled: on } } })}
          />
        </span>
      </div>
      {open && (
        <div className="row xs" style={{ paddingLeft: 36, flexWrap: 'wrap' }}>
          <span className="t2">Launch command</span>
          <label className="in" style={{ flex: 1 }}>
            <input
              key={cfg?.command ?? ''}
              defaultValue={cfg?.command ?? ''}
              placeholder={`${BACKEND[id].cmd} (found on PATH)`}
              aria-label={`Launch command for ${BACKEND[id].label}`}
              className="mono"
              onBlur={(e) => {
                const v = e.currentTarget.value.trim();
                if (v !== (cfg?.command ?? ''))
                  void patch({ backends: { [id]: { ...(cfg ?? { enabled }), command: v || undefined } } });
              }}
            />
          </label>
          <span className="t3">Empty = use PATH</span>
          {info?.command && (
            <div className="mono t3 ell" style={{ flexBasis: '100%' }} title={info.command}>
              Runs now: {info.command}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** st-agents: per-agent connection, plan and usage source, plus delegation limits (D22, D24, D31–D33). */
export function AgentsSettings() {
  const { agents, pending, recheck } = useAgentStatus();
  const connect = useConnect(recheck);
  const { usage } = useUsage();
  const { settings, patch } = useSettings();
  return (
    <>
      {agents === undefined && !pending && (
        <div className="note-k">
          <Icon name="warn" size="s" />
          Agent detection is not available yet; showing the supported agents without their login state.
        </div>
      )}
      <div className="row t3 xs">
        <span className="grow">
          Sign-in runs the CLI’s own login in the terminal drawer; {APP_NAME} never sees a token.
        </span>
        <button
          type="button"
          className="btn sm"
          disabled={connect.checking}
          onClick={() => void connect.check()}
        >
          <Icon name="refresh" size="s" />
          Re-check all
        </button>
      </div>
      <NewSessionDefaults agents={agents} />
      {(Object.keys(PROVIDERS) as ProviderId[]).map((p) => {
        const u = usage.find((x) => x.provider === p);
        return (
          <div
            className="card stack"
            style={{ padding: 'var(--s2) var(--s3)', gap: 8 }}
            key={p}
            data-testid={`agent-${p}`}
          >
            <div className="row">
              <Avatar provider={p} size="l" />
              <div className="grow">
                <b className="sm">{PROVIDERS[p].label}</b>
                <div className="t3 xs">
                  {PROVIDERS[p].backends.length > 1
                    ? 'Two ways to connect · a session uses the one you’re signed in to'
                    : (u?.login.plan ?? '')}
                </div>
              </div>
            </div>
            {PROVIDERS[p].backends.map((b) => (
              <BackendRow key={b} id={b} info={agents?.find((a) => a.backend === b)} connect={connect} />
            ))}
          </div>
        );
      })}
      <div className="sh3">Delegation</div>
      <div className="card pad row" data-testid="delegation">
        <div className="grow">
          <div className="sm">Helper sessions</div>
          <div className="t3 xs">
            An agent asks you before it starts another session, unless you turned on auto-delegate for that
            session · {settings?.hub.kimiAgentApproval ? 'Kimi follows the same rules' : 'Kimi always asks'}
          </div>
        </div>
        <label className="row xs t2 gap-1h" title="How many levels of helpers may start helpers of their own">
          Levels
          <select
            className="pill"
            style={{ height: 26 }}
            value={settings?.hub.maxDepth ?? 2}
            onChange={(e) => patch({ hub: { maxDepth: Number(e.target.value) } })}
          >
            {[1, 2].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="row xs t2 gap-1h" title="Helpers one session may run at the same time">
          At once
          <select
            className="pill"
            style={{ height: 26 }}
            value={settings?.hub.maxRunningChildren ?? 4}
            onChange={(e) => patch({ hub: { maxRunningChildren: Number(e.target.value) } })}
          >
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      <KimiAgentApproval className="card pad row" />
      <div className="sh3">Usage</div>
      <div className="card pad row">
        <div className="grow">
          <div className="sm">Warn me near a limit</div>
          <div className="t3 xs">
            The strip turns amber and offers a calm next step at this percentage of any window
          </div>
        </div>
        <select
          className="pill"
          style={{ height: 26 }}
          aria-label="Warn threshold"
          value={settings?.usageWarnPct ?? 90}
          onChange={(e) => patch({ usageWarnPct: Number(e.target.value) })}
        >
          {[70, 80, 90, 95, 100].map((n) => (
            <option key={n} value={n}>
              {n === 100 ? 'only at the limit' : `${n}%`}
            </option>
          ))}
        </select>
      </div>
      <div className="sh3">Setup</div>
      <div className="card pad row" data-testid="rerun-onboarding">
        <div className="grow">
          <div className="sm">First-run setup</div>
          <div className="t3 xs">Pick a project and connect agents again</div>
        </div>
        <button type="button" className="btn sm" onClick={() => overlays.openOnboarding()}>
          Run setup again
        </button>
      </div>
    </>
  );
}
