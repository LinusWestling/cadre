import type { SessionSummary } from '@aieditor/shared';
import { attempt } from '../../../api/action.ts';
import { IconButton, Segmented, Toggle } from '../../../design/controls.tsx';
import { usePopover } from '../../../design/hooks/usePopover.ts';
import { Avatar, Icon } from '../../../design/Icon.tsx';
import { Popover } from '../../../design/Popover.tsx';
import { RollingNumber } from '../../../design/RollingNumber.tsx';
import { useSettings } from '../../../domains/settings/data.ts';
import { useApp } from '../../../state/app.tsx';
import '../../../domains/sessions/components/hub.css';
import { liveHubChildren } from './useHub.ts';

/**
 * ag-auto: the per-session auto-delegate chip (always visible while on) and its popover with the
 * limits. The daemon enforces the limits (D24); this only shows and toggles them. Children never
 * inherit the toggle. Max depth / children are app settings (desktop only; the phone reads them).
 */
export function AutoDelegateControl({
  session,
  sessions,
  menuButton,
  reported,
}: {
  session: SessionSummary;
  sessions: SessionSummary[];
  /** Also render the "…" session-menu button that opens the popover (chat header). */
  menuButton?: boolean;
  /** Children that reported back (see reportedChildren); they no longer count as running. */
  reported?: ReadonlySet<string>;
}) {
  const { api, toast } = useApp();
  const pop = usePopover();
  const { settings, patch } = useSettings();
  const limits = settings?.hub ?? { maxDepth: 2, maxRunningChildren: 4 };
  const running = liveHubChildren(sessions, session.id, reported).length;
  const isDesktop = api.role === 'desktop';

  const toggle = () =>
    void attempt(
      () => api.call('hub.autoDelegate.set', { sessionId: session.id, enabled: !session.autoDelegate }),
      toast,
    );
  const setLimit = (key: 'maxDepth' | 'maxRunningChildren', v: number) =>
    void patch({ hub: { ...limits, [key]: v } });
  const atLimit = running >= limits.maxRunningChildren;

  return (
    <div ref={pop.ref} className="rel row">
      {session.autoDelegate && (
        <button type="button" className="chip ac" onClick={pop.toggle} data-testid="autodelegate-chip">
          <Icon name="hub" size="s" />
          <span>
            Auto-delegate · <RollingNumber value={`${running}/${limits.maxRunningChildren}`} />
          </span>
        </button>
      )}
      {menuButton && (
        <IconButton icon="more" label="Session menu" ghost className="sm" onClick={pop.toggle} />
      )}
      {pop.open && (
        <Popover align="right" width={310} className="hub-auto-pop" testId="autodelegate-pop">
          <div className="row">
            <b>Auto-delegate</b>
            <span className="sp" />
            <Toggle on={session.autoDelegate} onChange={toggle} label="Auto-delegate" />
          </div>
          <div className="t2 sm">This session may start sessions without asking, within limits.</div>
          <div className="stack gap-1h">
            <div className="row sm">
              <span className="t2">Max depth</span>
              <span className="sp" />
              <Limit
                label="Max depth"
                values={[1, 2]}
                value={limits.maxDepth}
                disabled={!isDesktop}
                onPick={(v) => setLimit('maxDepth', v)}
              />
            </div>
            <div className="row sm">
              <span className="t2">Max running children</span>
              <span className="sp" />
              <Limit
                label="Max running children"
                values={[2, 4, 6]}
                value={limits.maxRunningChildren}
                disabled={!isDesktop}
                onPick={(v) => setLimit('maxRunningChildren', v)}
              />
            </div>
            <div className="row sm">
              <span className="t2">Running now</span>
              <span className="sp" />
              <b className={atLimit ? 'warn-t' : ''}>
                <RollingNumber value={running} /> of {limits.maxRunningChildren}
              </b>
            </div>
          </div>
          <hr className="d" />
          <div className="row xs t2 gap-1h hub-auto-kimi">
            <Avatar provider="kimi" size="s" />
            <span>Kimi spawns always ask: its membership covers interactive use only.</span>
          </div>
          <div className="t3 xs">
            Children never inherit auto-delegate. Their shell and network actions follow their own approval
            mode.
          </div>
        </Popover>
      )}
    </div>
  );
}

/** One limit as a segmented number choice; picking the current value does nothing. */
function Limit({
  label,
  values,
  value,
  disabled,
  onPick,
}: {
  label: string;
  values: number[];
  value: number;
  disabled?: boolean;
  onPick: (v: number) => void;
}) {
  return (
    <Segmented
      ariaLabel={label}
      value={String(value)}
      options={values.map((v) => ({ value: String(v), label: v, disabled }))}
      onChange={(v) => Number(v) !== value && onPick(Number(v))}
    />
  );
}
