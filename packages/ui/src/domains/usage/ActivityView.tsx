import { Icon } from '../../design/Icon.tsx';
import { countTitle } from '../sessions/list.ts';
import { fmtReset } from './format.ts';
import type { Activity } from './statusbar.ts';

/** The left group: the dot, current activity or plan step, and the sub-agents chip. */
export function ActivityView({
  activity: a,
  elapsed,
  onToggle,
  subs,
  onSwitch,
  now,
}: {
  activity: Activity;
  elapsed: string;
  onToggle: () => void;
  subs: { active: number; total: number; needs: boolean; onClick: (() => void) | undefined } | undefined;
  onSwitch: (() => void) | undefined;
  now: number;
}) {
  const paused = a.kind === 'paused';
  const text = paused
    ? `Paused until ${a.until ? fmtReset(a.until, new Date(now)) : 'the limit resets'}`
    : a.text;
  return (
    <div className="sb-act">
      <button
        type="button"
        className="sb-main"
        onClick={onToggle}
        aria-live="polite"
        data-testid="status-text"
      >
        {a.kind === 'working' ? (
          <span className="sb-dot pulse" />
        ) : a.kind === 'done' || a.kind === 'ready' ? (
          <span className="sb-ok">
            <Icon name="check" size="s" />
          </span>
        ) : (
          <span className={`sb-dot ${a.kind}`} />
        )}
        <span className={`sb-what${a.kind === 'working' ? ' live' : ''}`}>{text}</span>
        {a.kind === 'approval' && a.detail && <span className="sb-dim sb-mono sb-cut">{a.detail}</span>}
        {a.kind === 'working' && a.detail && <span className="sb-dim sb-cut">· {a.detail}</span>}
        {a.kind === 'working' && elapsed && <span className="sb-dim sb-el">{elapsed}</span>}
      </button>
      {paused && onSwitch && (
        <button type="button" className="sb-chip" onClick={onSwitch}>
          Switch agent
        </button>
      )}
      {subs && (
        <button
          type="button"
          className="sb-chip"
          onClick={subs.onClick}
          disabled={!subs.onClick}
          title={countTitle(subs.active, subs.total)}
          aria-label={`${countTitle(subs.active, subs.total)}. Show them in the sidebar`}
          data-testid="subs-chip"
          data-needs={subs.needs ? '1' : undefined}
        >
          <span className="sb-dots" aria-hidden="true">
            {Array.from({ length: Math.min(subs.total, 6) }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static positional dots
              <i key={i} className={i < subs.active ? 'r' : ''} />
            ))}
          </span>
          {subs.active}/{subs.total}
        </button>
      )}
      <button type="button" className="sb-fill" tabIndex={-1} aria-hidden="true" onClick={onToggle} />
    </div>
  );
}
