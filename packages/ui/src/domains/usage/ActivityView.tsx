import { useState } from 'react';
import { Orb } from '../../design/Orb.tsx';
import type { OrbShape } from '../../design/orb.ts';
import { Menu } from '../../design/Popover.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { countTitle } from '../sessions/list.ts';
import { fmtReset } from './format.ts';
import type { Activity } from './statusbar.ts';

/** The left group: the orb, current activity or plan step, and the sub-agents chip. */
export function ActivityView({
  activity: a,
  shape,
  elapsed,
  action,
  firstResult,
  onToggle,
  usage,
  subs,
  now,
}: {
  activity: Activity;
  shape: OrbShape;
  elapsed: string;
  action: (() => void) | undefined;
  firstResult: string | false | null | undefined;
  onToggle: () => void;
  usage?: { expanded: boolean; controls?: string; popup?: 'dialog' };
  subs:
    | { active: number; total: number; needs: boolean; onClick: (() => void) | undefined; hint: string }
    | undefined;
  now: number;
}) {
  const [resumeAt, setResumeAt] = useState<HTMLElement | null>(null);
  const resume = (a.kind === 'stopped' || a.kind === 'failed') && action;
  const paused = a.kind === 'paused';
  const text = paused
    ? `Paused until ${a.until ? fmtReset(a.until, new Date(now)) : 'the limit resets'}`
    : a.text;
  const label = paused
    ? a.until
      ? text
      : 'Limit reached'
    : a.kind === 'working' && elapsed
      ? 'Working'
      : a.kind === 'done'
        ? text.replace('Done in ', 'Done ')
        : a.kind === 'failed'
          ? 'Failed'
          : text;
  const title = [
    text,
    a.kind === 'working' && a.detail,
    a.kind === 'done' && firstResult,
    action && (a.kind === 'failed' || a.kind === 'stopped') && 'Resume session',
  ]
    .filter(Boolean)
    .join(' · ');
  if (a.kind === 'ready' && !subs) return null;
  return (
    <div className="sb-act">
      {a.kind !== 'ready' && (
        <button
          type="button"
          className="sb-main"
          onClick={resume ? (e) => setResumeAt(resumeAt ? null : e.currentTarget) : (action ?? onToggle)}
          aria-live="polite"
          aria-expanded={resume ? !!resumeAt : action ? undefined : usage?.expanded}
          aria-controls={action ? undefined : usage?.controls}
          aria-haspopup={resume ? 'menu' : action ? undefined : usage?.popup}
          title={title}
          aria-label={title}
          data-testid="status-text"
        >
          <Orb shape={shape} className={`sb-orb ${a.kind}`} />
          <span className={`sb-what${a.kind === 'working' ? ' live' : ''}`}>{label}</span>

          {a.kind === 'working' && elapsed && <span className="sb-dim sb-el">{elapsed}</span>}
        </button>
      )}
      {resume && resumeAt && (
        <Menu
          anchor={resumeAt}
          onClose={() => setResumeAt(null)}
          items={[{ label: 'Resume session', icon: 'refresh', run: resume }]}
        />
      )}
      {subs && (
        <button
          type="button"
          className="sb-chip"
          onClick={subs.onClick}
          disabled={!subs.onClick}
          title={`${countTitle(subs.active, subs.total)} · ${subs.hint}`}
          aria-label={`${countTitle(subs.active, subs.total)}. ${subs.hint}`}
          data-testid="subs-chip"
          data-needs={subs.needs ? '1' : undefined}
        >
          <span className="sb-dots" aria-hidden="true">
            {Array.from({ length: Math.min(subs.total, 6) }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static positional dots
              <i key={i} className={i < subs.active ? 'r' : ''} />
            ))}
          </span>
          <RollingNumber value={`${subs.active}/${subs.total}`} />
        </button>
      )}
    </div>
  );
}
