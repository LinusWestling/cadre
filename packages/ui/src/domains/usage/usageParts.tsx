import type { CSSProperties } from 'react';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import type { PlanProgress } from './logic.ts';

/** How much is used, coloured by the `data-tone` around it. */
export function UsageBar({ pct }: { pct: number | null }) {
  const value = Math.min(100, Math.max(0, pct ?? 0));
  return (
    <span className="usage-bar" aria-hidden="true">
      <i style={{ '--v': value } as CSSProperties} />
    </span>
  );
}

/** The agent's own to-do list for this turn. */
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
