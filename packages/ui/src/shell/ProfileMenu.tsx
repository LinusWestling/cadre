import {
  type AgentBackendInfo,
  APP_NAME,
  PROVIDER_IDS,
  PROVIDERS,
  type ProviderId,
  type ThemePref,
} from '@aieditor/shared';
import { type ReactNode, useEffect, useState } from 'react';
import { useRpc } from '../api/hooks.ts';
import { Segmented } from '../design/controls.tsx';
import { Dot } from '../design/Dot.tsx';
import { Avatar, Icon } from '../design/Icon.tsx';
import {
  ConnectButtons,
  type ConnectState,
  connectState,
  loginCommandFor,
  statusText,
  useConnect,
} from '../domains/agents/AgentConnect.tsx';
import { useAgentStatus } from '../domains/agents/data.ts';
import { AgentDetail } from '../domains/agents/knowledge/AgentDetail.tsx';
import {
  type KnowledgeView,
  useInstructions,
  useMemory,
  useSkills,
} from '../domains/agents/knowledge/data.ts';
import { MemoryView } from '../domains/agents/knowledge/MemoryView.tsx';
import { SkillsView } from '../domains/agents/knowledge/SkillsView.tsx';
import { useUsage } from '../domains/usage/data.ts';
import { useApp } from '../state/app.tsx';
import { desktop, hint } from '../state/desktop.ts';
import { overlays } from '../state/overlays.ts';
import { useUpdate } from '../state/update.ts';
import { ProviderCard } from './ProviderCard.tsx';

/** The one backend that speaks for a provider: the one in use, else any signed in, else the one to fix. */
function pickBackend(
  agents: AgentBackendInfo[],
  provider: ProviderId,
  inUse: string | undefined,
): AgentBackendInfo | undefined {
  const mine = agents.filter((a) => a.provider === provider);
  return (
    mine.find((a) => a.backend === inUse && connectState(a) === 'ok') ??
    mine.find((a) => connectState(a) === 'ok') ??
    mine.find((a) => a.installed && loginCommandFor(a)) ??
    mine.find((a) => a.installed) ??
    mine[0]
  );
}

const PILL: Record<ConnectState, { text: string; tone: string }> = {
  ok: { text: 'Signed in', tone: 'ac' },
  'signed-out': { text: 'Not signed in', tone: 'warn' },
  expired: { text: 'Login expired', tone: 'warn' },
  unknown: { text: 'Not confirmed', tone: 'warn' },
  'no-cli-login': { text: 'No API key', tone: 'warn' },
  missing: { text: 'Not installed', tone: '' },
};

/** sh-profile (D31): the account panel. Computer, agents (status + one action), devices, theme, app actions. */
export function ProfileMenu({ onClose }: { onClose: () => void }) {
  const { api, theme, setTheme, repo } = useApp();
  const { usage, settings, refresh } = useUsage();
  // The daemon probes logins once at start: opening the menu re-reads them (a CLI installed or signed in since).
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per open
  useEffect(() => {
    void refresh().catch(() => {});
  }, []);
  const { agents, recheck } = useAgentStatus();
  const connect = useConnect(recheck);
  const devices = useRpc('devices.list', api.role === 'desktop' ? {} : null);
  const update = useUpdate();
  const isDesktop = api.role === 'desktop';
  const [view, setView] = useState<KnowledgeView | null>(null);
  const { skills } = useSkills(repo?.id, isDesktop);
  const memories = useMemory(repo?.id, isDesktop).list?.memories;
  const { files: instr } = useInstructions(repo?.id, isDesktop);
  const go = (fn: () => void) => () => {
    onClose();
    fn();
  };
  /** A provider's speaking backend, its state and the status pill (the home rows and the agent view share it). */
  const agentOf = (p: ProviderId) => {
    const u = usage.find((x) => x.provider === p);
    const info = agents ? pickBackend(agents, p, u?.backend) : undefined;
    // Without agent detection (not implemented yet) fall back to what the usage store knows.
    const state: ConnectState = agents
      ? connectState(info)
      : u?.login.status === 'signed-in'
        ? 'ok'
        : u?.login.status === 'signed-out'
          ? 'signed-out'
          : u?.login.status === 'expired'
            ? 'expired'
            : 'unknown';
    const pill = PILL[state];
    const plan = info?.login.plan ?? u?.login.plan;
    const chip: ReactNode = (
      <span
        className={`chip${pill.tone ? ` ${pill.tone}` : ''}`}
        title={info ? `${info.backend} · ${statusText(info)}` : undefined}
      >
        <Dot tone={state === 'ok' ? 'ok' : state === 'missing' ? 'idle' : 'warn'} />
        {pill.text}
        {state === 'ok' && plan ? ` · ${plan}` : ''}
      </span>
    );
    return { u, info, state, chip };
  };

  if (view) {
    const back = () => setView(null);
    return (
      <div className="pop acct" data-testid="profile-menu">
        {view.kind === 'agent' ? (
          (() => {
            const a = agentOf(view.provider);
            return (
              <AgentDetail
                provider={view.provider}
                info={a.info}
                usage={a.u}
                warnAt={settings?.usageWarnPct ?? 90}
                pill={a.chip}
                onBack={back}
                onSkills={() => setView({ kind: 'skills' })}
              />
            );
          })()
        ) : view.kind === 'skills' ? (
          <SkillsView onBack={back} />
        ) : (
          <MemoryView onBack={back} />
        )}
      </div>
    );
  }

  const rows = PROVIDER_IDS.map((p) => ({ p, ...agentOf(p) }));
  const ready = rows.filter((r) => r.state !== 'missing');
  const missing = rows.filter((r) => r.state === 'missing');
  const skillWarn = (skills ?? []).filter((s) => s.claude === 'missing').length;
  const instrWarn = (instr ?? []).filter((f) => f.state === 'own-text' || f.state === 'missing').length;
  return (
    <div className="pop acct" data-testid="profile-menu">
      <div className="acct-sec acct-hd">
        <span className="me-btn" style={{ width: 40, height: 40, flex: 'none' }}>
          <span className="ring" />
          <span className="face">
            <Icon name="user" />
          </span>
        </span>
        <div className="min0">
          <b className="ell" style={{ display: 'block' }}>
            {api.app?.hostname ?? 'This computer'}
          </b>
          <div className="t3 xs ell">
            {APP_NAME} {api.app?.version} · no {APP_NAME} account
          </div>
        </div>
      </div>

      <div className="acct-sec">
        <div className="acct-sh">
          <span className="cap grow">Agents</span>
          <button
            type="button"
            className="btn sm"
            disabled={connect.checking}
            title="Check every agent again"
            onClick={() => void connect.check()}
          >
            <Icon name="refresh" size="s" />
            {connect.checking ? 'Checking…' : 'Re-check'}
          </button>
          {isDesktop && (
            <button type="button" className="btn sm" onClick={go(() => overlays.openSettings('agents'))}>
              <Icon name="gear" size="s" />
              Manage
            </button>
          )}
        </div>
        <div className="acct-cards">
          {ready.map(({ p, u, info, state, chip }) => (
            <ProviderCard
              key={p}
              provider={p}
              u={u}
              warnAt={settings?.usageWarnPct ?? 90}
              info={info}
              ok={state === 'ok'}
              chip={chip}
              connect={connect}
              onSignIn={onClose}
              onOpen={isDesktop ? () => setView({ kind: 'agent', provider: p }) : undefined}
            />
          ))}
        </div>
        {missing.length > 0 && (
          <div className="stack gap-1h">
            <span className="acct-sub">Not installed</span>
            <div className="acct-list">
              {missing.map(({ p, info }) => (
                <div key={p} className="acct-lrow" data-testid={`prov-${p}`}>
                  <Avatar provider={p} />
                  <span className="sm ell grow t2">{PROVIDERS[p].label}</span>
                  {info && <ConnectButtons info={info} connect={connect} compact />}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {isDesktop && (
        <div className="acct-sec">
          <div className="acct-sh">
            <span className="cap grow">Knowledge</span>
          </div>
          <div className="acct-list">
            <button
              type="button"
              className="it"
              onClick={() => setView({ kind: 'skills' })}
              data-testid="open-skills"
            >
              <Icon name="skill" size="s" />
              <span className="sm">Skills</span>
              <span className="t3 xs grow ell">
                {skills ? `${skills.length} skill${skills.length === 1 ? '' : 's'}` : ''}
              </span>
              {skillWarn > 0 && <span className="xs warn-t">{skillWarn} not linked</span>}
              <Icon name="cr" size="s" />
            </button>
            <button
              type="button"
              className="it"
              onClick={() => setView({ kind: 'memory' })}
              data-testid="open-memory"
            >
              <Icon name="spark" size="s" />
              <span className="sm">Memory</span>
              <span className="t3 xs grow ell">
                {repo
                  ? memories
                    ? `${memories.length} memor${memories.length === 1 ? 'y' : 'ies'} · ${repo.name}`
                    : repo.name
                  : 'no repository open'}
              </span>
              {instrWarn > 0 && <span className="xs warn-t">{instrWarn} to fix</span>}
              <Icon name="cr" size="s" />
            </button>
          </div>
        </div>
      )}

      <div className="acct-sec">
        <div className="acct-sh">
          <span className="cap grow">Devices</span>
          {isDesktop && (
            <button type="button" className="btn sm" onClick={go(() => overlays.openSettings('remote'))}>
              <Icon name="plus" size="s" />
              Pair device
            </button>
          )}
        </div>
        <div className="acct-list">
          {(devices.data ?? []).map((d) => (
            <button
              type="button"
              key={d.id}
              className="it"
              onClick={go(() => overlays.openSettings('remote'))}
            >
              <Icon name={d.kind === 'installed-app' ? 'phone' : 'monitor'} size="s" />
              <span className="sm ell">
                {d.name} · {d.kind === 'installed-app' ? 'installed app' : 'browser'}
              </span>
              <span className="sp" />
              {d.connected && <Dot tone="ok" />}
              <span className="t3 xs">
                {d.connected ? 'now' : d.lastSeenAt ? new Date(d.lastSeenAt).toLocaleDateString() : ''}
              </span>
            </button>
          ))}
          {!devices.data?.length && <div className="acct-lrow t3 sm">No paired devices</div>}
        </div>
      </div>

      <div className="acct-sec">
        <div className="row">
          <span className="sm grow">Theme</span>
          <Segmented<ThemePref>
            ariaLabel="Theme"
            value={theme}
            onChange={setTheme}
            options={[
              { value: 'system', icon: 'monitor', label: 'System' },
              { value: 'dark', icon: 'moon', label: 'Dark' },
              { value: 'light', icon: 'sun', label: 'Light' },
            ]}
          />
        </div>
      </div>
      {isDesktop && (
        <div className="acct-sec" style={{ gap: 2, paddingBlock: 'var(--s2)' }}>
          <button
            type="button"
            className="it"
            onClick={go(() => overlays.openSettings('agents'))}
            data-testid="open-settings"
          >
            <Icon name="gear" size="s" />
            <span className="sm">Settings</span>
            <span className="kbd k">{hint(',')}</span>
          </button>
          <button
            type="button"
            className="it"
            onClick={go(() => {
              desktop?.checkForUpdates?.();
              overlays.setUpdate(true);
            })}
          >
            <Icon name="download" size="s" />
            <span className="sm">Check for updates</span>
            {update.state === 'downloaded' && (
              <span className="chip ac k" style={{ height: 20 }}>
                {update.version} ready
              </span>
            )}
          </button>
          <button
            type="button"
            className="it"
            onClick={go(() => overlays.setQuit(true))}
            data-testid="quit-btn"
          >
            <Icon name="power" size="s" />
            <span className="sm">Quit {APP_NAME}</span>
            <span className="kbd k">{hint('Q')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
