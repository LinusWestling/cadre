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
import { callName, skillKey, useAgentTools, useSkills } from './data.ts';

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
              onClick={() => overlays.openSettings('knowledge')}
            >
              All skills
              <Icon name="cr" size="s" />
            </button>
          </Disclosure>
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
