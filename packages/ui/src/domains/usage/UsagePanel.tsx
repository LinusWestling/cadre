import type { AgentBackendInfo, BackendId, ProviderUsage } from '@aieditor/shared';
import { Icon } from '../../design/Icon.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { fmtMoney } from './format.ts';
import type { PlanProgress } from './logic.ts';

const BACKEND_NAMES: Partial<Record<BackendId, string>> = {
  'claude-native': 'Native CLI',
  'claude-acp': 'ACP adapter',
  'antigravity-acp': 'Antigravity',
  'gemini-cli-acp': 'Gemini CLI',
};

export function backendName(info: AgentBackendInfo): string {
  return BACKEND_NAMES[info.backend] ?? info.backend.replace(/-acp$/, '');
}

export function loginLine(info: AgentBackendInfo): string {
  const { status, plan } = info.login;
  if (status === 'signed-in') return plan ? `Signed in · ${plan}` : 'Signed in';
  if (status === 'expired') return 'Login expired · Needs sign-in';
  if (status === 'signed-out') return 'Needs sign-in';
  return 'Sign-in status unknown';
}

export function UsageSpend({ u }: { u: ProviderUsage | undefined }) {
  if (!u?.spend) return null;
  const parts = [
    u.spend.session !== undefined && `${fmtMoney(u.spend.session, u.spend.currency)} this session`,
    u.spend.today !== undefined && `${fmtMoney(u.spend.today, u.spend.currency)} today`,
    u.spend.month !== undefined &&
      `${fmtMoney(u.spend.month, u.spend.currency)}${u.spend.budget ? ` of ${fmtMoney(u.spend.budget, u.spend.currency)}` : ''} this month`,
  ].filter(Boolean);
  return (
    <div className="us-spend xs t2">
      <Icon name="key" size="s" />
      <span>
        <b>API spend</b> · {parts.join(' · ')}
      </span>
    </div>
  );
}

export function UsagePlan({ plan }: { plan: PlanProgress }) {
  return (
    <div className="sb-plan" data-testid="plan-steps">
      <div className="row xs t3">
        <b className="t2">Plan</b>
        <span>
          <RollingNumber value={`${plan.done}/${plan.total}`} /> done
        </span>
      </div>
      <ol>
        {plan.entries.map((entry, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: plan steps have no ids and are replaced as a whole
          <li key={index} className={entry.status}>
            <span className="mk" aria-hidden="true">
              {entry.status === 'completed' ? '✓' : entry.status === 'in_progress' ? '›' : '·'}
            </span>
            {entry.status === 'in_progress' ? (entry.activeForm ?? entry.content) : entry.content}
          </li>
        ))}
      </ol>
    </div>
  );
}
