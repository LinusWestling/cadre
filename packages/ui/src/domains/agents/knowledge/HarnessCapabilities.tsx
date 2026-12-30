import {
  APP_NAME,
  BACKEND_PROVIDER,
  type BackendId,
  type BuiltinTool,
  type McpServerInfo,
  PROVIDERS,
} from '@aieditor/shared';
import { useState } from 'react';
import { Dot } from '../../../design/Dot.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { Disclosure } from '../../../design/layout.tsx';
import { useApp } from '../../../state/app.tsx';
import { desktop } from '../../../state/desktop.ts';
import { overlays } from '../../../state/overlays.ts';
import { useConnectorChecks } from '../../connectors/data.ts';
import { connectorHealth } from '../../connectors/health.ts';
import { useAgentTools, useSkills } from './data.ts';

const MCP_GROUPS: Array<[McpServerInfo['scope'][], string]> = [
  [['app'], `Added by ${APP_NAME}`],
  [['user', 'repo'], 'Your config'],
  [['plugin'], 'From plugins'],
  [['cloud'], 'claude.ai connectors'],
];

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
  const { checks } = useConnectorChecks();
  return (
    <>
      {MCP_GROUPS.map(([scopes, title]) => {
        const rows = servers.filter((m) => scopes.includes(m.scope));
        if (!rows.length) return null;
        return (
          <div key={title} className="stack" style={{ gap: 0 }}>
            <span className="kn-sub">{title}</span>
            {rows.map((m) => {
              const check = m.scope === 'app' ? checks.get(m.name) : undefined;
              const health = m.skipped
                ? ({ label: 'Skipped', tone: 'warn' } as const)
                : !m.disabled && !check
                  ? ({ label: 'Configured', tone: 'idle' } as const)
                  : connectorHealth(!m.disabled, check);
              return (
                <div
                  key={`${m.scope}:${m.name}`}
                  className="kn-line"
                  title={[
                    m.name,
                    m.detail,
                    `${m.transport !== 'unknown' ? `${m.transport} · ` : ''}${m.source}`,
                    m.skipped ? 'The last detected harness did not support this transport' : '',
                  ]
                    .filter(Boolean)
                    .join('\n')}
                  data-testid="kn-mcp-row"
                >
                  <Dot tone={health.tone} />
                  <span className="mono sm ell" style={{ flex: '0 1 auto' }}>
                    {m.name}
                  </span>
                  <span className="t3 xs ell grow">{m.detail ?? m.source}</span>
                  <span className="t3 xs">{health.label}</span>
                </div>
              );
            })}
          </div>
        );
      })}
    </>
  );
}

/** Tools, MCP servers, skills and config reported for this harness. */
export function HarnessCapabilities({ backend }: { backend: BackendId }) {
  const { repo } = useApp();
  const provider = BACKEND_PROVIDER[backend];
  const { data: t, error, reload } = useAgentTools(backend, repo?.id);
  const { skills } = useSkills(repo?.id);
  const [open, setOpen] = useState('');
  const tog = (k: string) => () => setOpen(open === k ? '' : k);
  const mine = (skills ?? []).filter((s) => s.linkedInto.includes(provider));
  const off = t?.mcp.filter((m) => m.disabled).length ?? 0;
  const label = PROVIDERS[provider].label;
  const config = t?.configFiles[0];
  return (
    <div className="stack gap-1">
      {error && (
        <div className="note-k">
          {error.message}
          <button type="button" className="btn sm" onClick={reload}>
            Retry
          </button>
        </div>
      )}
      {!t && !error && <div className="t3 xs">Reading harness capabilities…</div>}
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
            <p className="t3 xs">
              Connection tests check the server. An agent can skip a connection type it doesn’t support.
            </p>
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => overlays.openSettings('integrations')}
            >
              Manage integrations <Icon name="cr" size="s" />
            </button>
          </Disclosure>
          <button
            type="button"
            className="btn sm ghost"
            onClick={() => overlays.openSettings('knowledge')}
            data-testid="kn-agent-skills"
          >
            Skills &amp; guidance{skills ? ` · ${mine.length} linked` : ''}
            <Icon name="cr" size="s" />
          </button>
        </>
      )}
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
