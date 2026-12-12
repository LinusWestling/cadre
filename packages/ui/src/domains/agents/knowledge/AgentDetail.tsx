import {
  type AgentBackendInfo,
  APP_NAME,
  type BuiltinTool,
  type McpServerInfo,
  PROVIDERS,
  type ProviderId,
  type ProviderUsage,
} from '@aieditor/shared';
import { type ReactNode, useState } from 'react';
import { useRpc } from '../../../api/hooks.ts';
import { Checkbox } from '../../../design/controls.tsx';
import { Dot } from '../../../design/Dot.tsx';
import { Avatar, Icon } from '../../../design/Icon.tsx';
import { Disclosure, PanelHeader } from '../../../design/layout.tsx';
import { Meter } from '../../../design/Meter.tsx';
import { useApp } from '../../../state/app.tsx';
import { desktop } from '../../../state/desktop.ts';
import { KimiAgentApproval } from '../../settings/KimiAgentApproval.tsx';
import { fmtReset } from '../../usage/format.ts';
import { useProviderModels } from '../data.ts';
import { visibleModels } from '../logic.ts';
import { useHiddenModels } from '../modelPrefs.ts';
import { callName, skillKey, useSkills } from './data.ts';

const MCP_GROUPS: Array<[McpServerInfo['scope'][], string]> = [
  [['app'], `Added by ${APP_NAME}`],
  [['user', 'repo'], 'Your config'],
  [['plugin'], 'From plugins'],
  [['cloud'], 'claude.ai connectors'],
];

/** Back button and title row of every drill-in view (sticky at the top of the profile menu). */
export function KnowledgeHeader({
  title,
  onBack,
  actions,
}: {
  title: ReactNode;
  onBack: () => void;
  actions?: ReactNode;
}) {
  return (
    <PanelHeader
      className="acct-sec kn-hd"
      title={<span className="row min0">{title}</span>}
      onBack={onBack}
      backTestId="kn-back"
      actions={actions}
    />
  );
}

/** The built-in tools as chips; hovering one explains it in the line below. */
function BuiltinTools({ tools }: { tools: BuiltinTool[] }) {
  const [tip, setTip] = useState<BuiltinTool | null>(null);
  if (!tools.length) return <div className="t3 xs">Not known for this CLI yet.</div>;
  return (
    <>
      <div className="kn-chips" onMouseLeave={() => setTip(null)}>
        {tools.map((b) => (
          <button
            type="button"
            key={b.name}
            className={`kn-chip mono${tip?.name === b.name ? ' on' : ''}`}
            title={b.about}
            onMouseEnter={() => setTip(b)}
            onFocus={() => setTip(b)}
            onBlur={() => setTip(null)}
            data-testid="kn-tool"
          >
            {b.name}
          </button>
        ))}
      </div>
      <div className="kn-tip xs" aria-live="polite" data-testid="kn-tool-tip">
        {tip ? (
          <>
            <b className="mono">{tip.name}</b> {tip.about}
          </>
        ) : (
          <span className="t3">Hover a tool to see what it does.</span>
        )}
      </div>
    </>
  );
}

/** The MCP servers grouped by where they come from. */
function McpServers({ servers }: { servers: McpServerInfo[] }) {
  return (
    <>
      {MCP_GROUPS.map(([scopes, title]) => {
        const rows = servers.filter((m) => scopes.includes(m.scope));
        if (!rows.length) return null;
        return (
          <div key={title} className="stack" style={{ gap: 0 }}>
            <span className="kn-sub">{title}</span>
            {rows.map((m) => (
              <div
                key={`${m.scope}:${m.name}`}
                className="kn-line"
                title={[
                  m.name,
                  m.detail,
                  `${m.transport !== 'unknown' ? `${m.transport} · ` : ''}${m.source}`,
                  m.disabled ? 'Turned off in the config' : '',
                ]
                  .filter(Boolean)
                  .join('\n')}
                data-testid="kn-mcp-row"
              >
                <Dot tone={m.disabled ? 'idle' : m.scope === 'cloud' ? 'cold' : 'ok'} />
                <span className="mono sm ell" style={{ flex: '0 1 auto' }}>
                  {m.name}
                </span>
                <span className="t3 xs ell grow">{m.detail ?? m.source}</span>
                {m.disabled && <span className="t3 xs">off</span>}
              </div>
            ))}
          </div>
        );
      })}
    </>
  );
}

function Models({ provider, open, onToggle }: { provider: ProviderId; open: boolean; onToggle: () => void }) {
  const models = useProviderModels(provider);
  const { hidden, setVisible } = useHiddenModels(provider);
  return (
    <Disclosure
      label="Models"
      meta={models ? `${visibleModels(models, hidden).length} of ${models.length}` : '…'}
      open={open}
      onToggle={onToggle}
      testId="kn-models"
    >
      {models === null ? (
        <div className="t3 xs">Loading models…</div>
      ) : models.length === 0 ? (
        <div className="t3 xs">No models listed by this provider.</div>
      ) : (
        models.map(({ id, label, description }) => (
          // biome-ignore lint/a11y/noLabelWithoutControl: Checkbox renders a labelable button.
          <label key={id} className="kn-line sm" title={description ?? id}>
            <Checkbox on={!hidden.has(id)} onChange={(on) => setVisible(id, on)} label={label} />
            <span className="ell">{label}</span>
          </label>
        ))
      )}
    </Disclosure>
  );
}

/** An agent's drill-in: its limits, models, built-in tools, MCP servers and the skills it loads. */
export function AgentDetail({
  provider,
  info,
  usage,
  warnAt,
  pill,
  onBack,
  onSkills,
}: {
  provider: ProviderId;
  info: AgentBackendInfo | undefined;
  usage: ProviderUsage | undefined;
  warnAt: number;
  pill: ReactNode;
  onBack: () => void;
  onSkills: () => void;
}) {
  const { repo } = useApp();
  const tools = useRpc(
    'agents.tools',
    info ? { backend: info.backend, ...(repo ? { repoId: repo.id } : {}) } : null,
  );
  const { skills } = useSkills(repo?.id);
  const [open, setOpen] = useState<string>('');
  const tog = (k: string) => () => setOpen(open === k ? '' : k);
  const t = tools.data;
  const mine = (skills ?? []).filter((s) => s.linkedInto.includes(provider));
  const off = t?.mcp.filter((m) => m.disabled).length ?? 0;
  const windows = usage?.windows.filter((w) => w.usedPct !== null) ?? [];
  const label = PROVIDERS[provider].label;
  const config = t?.configFiles[0];
  return (
    <div data-testid="kn-agent">
      <KnowledgeHeader
        onBack={onBack}
        title={
          <>
            <Avatar provider={provider} size="l" />
            <div className="stack min0" style={{ gap: 3 }}>
              <b className="sm ell">{label}</b>
              <div className="row gap-1h">
                {pill}
                {info && <span className="t3 xs mono">{info.backend}</span>}
              </div>
            </div>
          </>
        }
      />
      {windows.length > 0 && (
        <div className="acct-sec gap-1h">
          {windows.map((w) => (
            <Meter
              key={w.id}
              label={w.label}
              pct={w.usedPct}
              resetLabel={w.resetsAt ? fmtReset(w.resetsAt) : undefined}
              provider={provider}
              warnAt={warnAt}
            />
          ))}
        </div>
      )}
      {provider === 'kimi' && (
        <KimiAgentApproval className="acct-sec kn-foot" testId="kn-kimi-agent-approval" />
      )}
      <div className="acct-sec kn-groups">
        {!info && <div className="t3 sm">{label} is not set up on this computer.</div>}
        {info && <Models provider={provider} open={open === 'models'} onToggle={tog('models')} />}
        {info && tools.error && <div className="warn-t sm">{tools.error.message}</div>}
        {info && !t && !tools.error && <div className="t3 sm">Reading its config…</div>}
        {t && (
          <>
            <Disclosure
              label="Built-in tools"
              meta={t.builtin.length ? String(t.builtin.length) : 'not listed'}
              open={open === 'builtin'}
              onToggle={tog('builtin')}
              testId="kn-builtin"
            >
              <BuiltinTools tools={t.builtin} />
            </Disclosure>
            <Disclosure
              label="MCP servers"
              meta={`${t.mcp.length}${off ? ` · ${off} off` : ''}`}
              open={open === 'mcp'}
              onToggle={tog('mcp')}
              testId="kn-mcp"
            >
              <McpServers servers={t.mcp} />
            </Disclosure>
            <Disclosure
              label="Skills it loads"
              meta={skills ? String(mine.length) : '…'}
              open={open === 'skills'}
              onToggle={tog('skills')}
              testId="kn-agent-skills"
            >
              {mine.length ? (
                <div className="kn-chips">
                  {mine.map((s) => (
                    <span key={skillKey(s)} className="kn-chip mono" title={s.description}>
                      {provider === 'claude' ? callName(s) : s.name}
                    </span>
                  ))}
                </div>
              ) : (
                <div className="t3 xs">No skills reach {label} yet.</div>
              )}
              <button
                type="button"
                className="btn sm ghost"
                style={{ alignSelf: 'flex-start' }}
                onClick={onSkills}
              >
                All skills
                <Icon name="cr" size="s" />
              </button>
            </Disclosure>
          </>
        )}
      </div>
      {t && (
        <div className="acct-sec kn-foot">
          <span className="t3 xs grow">
            {t.note ?? `Read from ${label}’s own config. ${APP_NAME} never changes it.`}
          </span>
          {config && desktop?.openPath && (
            <button type="button" className="btn sm ghost" onClick={() => void desktop?.openPath?.(config)}>
              Open config
            </button>
          )}
        </div>
      )}
    </div>
  );
}
