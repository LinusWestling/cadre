import type { AgentBackendInfo, ProviderId, ProviderUsage } from '@aieditor/shared';
import { PROVIDERS } from '@aieditor/shared';
import type { ReactNode } from 'react';
import { IconButton } from '../design/controls.tsx';
import { Avatar, providerVar } from '../design/Icon.tsx';
import { Meter } from '../design/Meter.tsx';
import { ConnectButtons, type useConnect } from '../domains/agents/AgentConnect.tsx';
import { fmtMoney, fmtReset, roundPct } from '../domains/usage/format.ts';

/**
 * One installed agent in the profile menu (sh-profile): avatar, status pill, the one action it needs, the
 * drill-in arrow, and once signed in its two main limit windows (or the month against its budget).
 */
export function ProviderCard({
  provider: p,
  u,
  warnAt,
  info,
  ok,
  chip,
  connect,
  onSignIn,
  onOpen,
}: {
  provider: ProviderId;
  u: ProviderUsage | undefined;
  warnAt: number;
  info: AgentBackendInfo | undefined;
  ok: boolean;
  chip: ReactNode;
  connect: ReturnType<typeof useConnect>;
  onSignIn: () => void;
  /** Opens the agent's detail view (desktop only). */
  onOpen: (() => void) | undefined;
}) {
  const multi = PROVIDERS[p].backends.length > 1;
  const w = ok ? (u?.windows.filter((x) => x.usedPct !== null).slice(0, 2) ?? []) : [];
  const spend = ok && !w.length && u?.spend?.month !== undefined && u.spend.budget ? u.spend : undefined;
  const budget =
    spend?.month !== undefined && spend.budget ? { month: spend.month, budget: spend.budget } : null;
  return (
    <div className="acct-card" data-testid={`prov-${p}`}>
      <div className="acct-card-hd">
        <Avatar provider={p} size="l" />
        <div className="stack gap-1 min0">
          <b className="sm ell">{PROVIDERS[p].label}</b>
          <div className="row gap-1h wrap">
            {chip}
            {ok && multi && info && (
              <span className="t3 xs">
                via {info.backend === 'claude-native' ? 'native login' : info.backend.replace('-acp', '')}
              </span>
            )}
          </div>
        </div>
        <div className="row gap-1h">
          {info && !ok && <ConnectButtons info={info} connect={connect} compact onSignIn={onSignIn} />}
          {onOpen && (
            <IconButton
              icon="cr"
              label={`${PROVIDERS[p].label}: models, tools, MCP servers and skills`}
              title="Models, tools, MCP servers and skills"
              size="s"
              onClick={onOpen}
              data-testid={`prov-open-${p}`}
            />
          )}
        </div>
      </div>
      {(w.length > 0 || budget) && (
        <div className="acct-card-bd">
          {w.map((x) => (
            <Meter
              key={x.id}
              label={x.label}
              pct={x.usedPct}
              resetLabel={x.resetsAt ? fmtReset(x.resetsAt) : undefined}
              provider={p}
              warnAt={warnAt}
            />
          ))}
          {budget && spend ? (
            <div className="mline">
              <span>month</span>
              <span
                className="meter p"
                style={{
                  ['--v' as string]: `${Math.min(100, (budget.month / budget.budget) * 100)}%`,
                  ['--pc' as string]: providerVar(p),
                }}
              />
              <b>{roundPct((budget.month / budget.budget) * 100)}%</b>
              <span className="rs">
                {spend.today !== undefined ? fmtMoney(spend.today, spend.currency) : ''}
              </span>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
