import { APP_NAME, type BackendId, type BuiltinTool, type McpServerInfo } from '@aieditor/shared';
import { useState } from 'react';
import { Dot } from '../../../design/Dot.tsx';
import { useApp } from '../../../state/app.tsx';
import { desktop } from '../../../state/desktop.ts';
import { overlays } from '../../../state/overlays.ts';
import { useConnectorChecks } from '../../connectors/data.ts';
import { connectorHealth } from '../../connectors/health.ts';
import { useAgentTools } from './data.ts';

const MCP_GROUPS: Array<[McpServerInfo['scope'][], string]> = [
  [['app'], `Added by ${APP_NAME}`],
  [['user', 'repo'], 'Your config'],
  [['plugin'], 'From plugins'],
  [['cloud'], 'claude.ai connectors'],
];

/** The built-in tools as chips; hovering one explains it in the line below. */
function BuiltinTools({ tools }: { tools: BuiltinTool[] }) {
  const [tip, setTip] = useState<BuiltinTool | null>(null);
  if (!tools.length) return <p className="m0 t3 xs">Tools unavailable</p>;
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
      <div aria-live="polite" data-testid="kn-tool-tip">
        {tip && (
          <div className="kn-tip xs">
            <b className="mono">{tip.name}</b> {tip.about}
          </div>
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
                : (connectorHealth({ enabled: !m.disabled }, check) ??
                  ({ label: 'Configured', tone: 'idle' } as const));
              return (
                <div
                  key={`${m.scope}:${m.name}`}
                  className="kn-line"
                  title={[
                    m.name,
                    m.detail,
                    `${m.transport !== 'unknown' ? `${m.transport} · ` : ''}${m.source}`,
                    m.skipped ? 'This agent does not support this connection type' : '',
                  ]
                    .filter(Boolean)
                    .join('\n')}
                  data-testid="kn-mcp-row"
                >
                  <Dot tone={health.tone} />
                  <span className="mono sm ell" style={{ flex: '0 1 auto' }}>
                    {m.name}
                  </span>
                  <span className="t3 xs ell grow">
                    {m.scope === 'user' || m.scope === 'repo' ? (m.detail ?? m.source) : ''}
                  </span>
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

/** Built-in tools and detected MCP servers for an agent. */
export function HarnessCapabilities({ backend }: { backend: BackendId }) {
  const { repo } = useApp();
  const { data: tools, error, reload } = useAgentTools(backend, repo?.id);
  const config = tools?.configFiles[0];
  return (
    <div className="agent-capabilities stack gap-2">
      {error && (
        <div className="note-k" role="alert">
          {error.message}
          <button type="button" className="btn sm" onClick={reload}>
            Retry
          </button>
        </div>
      )}
      {!tools && !error && (
        <span className="sm t2" role="status">
          Loading tools…
        </span>
      )}
      {tools && (
        <>
          {tools.note && <p className="m0 t2 sm">{tools.note}</p>}
          <div className="stack gap-1" data-testid="kn-builtin">
            <b>Built-in tools</b>
            <BuiltinTools tools={tools.builtin} />
          </div>
          <div className="stack gap-1" data-testid="kn-mcp">
            <b>Detected MCP servers</b>
            <McpServers servers={tools.mcp} />
          </div>
          <div className="row wrap gap-2">
            {config && desktop?.openPath && (
              <button type="button" className="btn sm ghost" onClick={() => void desktop?.openPath?.(config)}>
                Open config
              </button>
            )}
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => overlays.openSettings('integrations')}
            >
              Manage integrations
            </button>
          </div>
        </>
      )}
    </div>
  );
}
