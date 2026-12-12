import {
  type AgentBackendInfo,
  type ApprovalMode,
  PROVIDERS,
  type ProviderId,
  type ProviderUsage,
  type SessionSummary,
} from '@aieditor/shared';
import { useNow } from '../../design/hooks/useNow.ts';
import { Icon } from '../../design/Icon.tsx';
import { Glyph } from '../../design/layout.tsx';
import { Sheet } from '../../design/Sheet.tsx';
import { MODE_ORDER, MODES } from '../../domains/sessions/logic.ts';
import { installedUsageRows } from '../../domains/usage/logic.ts';
import { UsageDetails } from '../../domains/usage/UsagePanel.tsx';

/* Bottom sheets of the phone chat: usage (ph-usage), approval mode (ph-mode), Yolo confirm (ph-yolo-confirm). */

export function UsageSheet({
  usage,
  agents,
  activeProvider,
  sessionId,
  warnPct,
  onClose,
}: {
  usage: ProviderUsage[];
  agents: AgentBackendInfo[] | undefined;
  activeProvider: ProviderId;
  sessionId: string;
  warnPct: number;
  onClose: () => void;
}) {
  const now = useNow(1000);
  const upd =
    usage
      .map((u) => u.updatedAt)
      .sort()
      .pop() ?? '';
  const rows = installedUsageRows(agents, usage, warnPct);
  return (
    <Sheet
      title={
        <>
          Plan usage
          {upd && (
            <div className="t3 xs">
              Updated {Math.max(0, Math.round((now - new Date(upd).getTime()) / 1000))} s ago
            </div>
          )}
        </>
      }
      onClose={onClose}
      gap="var(--s2)"
      tall
      testId="ph-usage"
    >
      <UsageDetails
        rows={rows}
        activeProvider={activeProvider}
        sessionId={sessionId}
        warnPct={warnPct}
        onNavigate={onClose}
      />
    </Sheet>
  );
}

export function ModeSheet({
  s,
  info,
  onPick,
  onClose,
}: {
  s: SessionSummary;
  info?: AgentBackendInfo | undefined;
  onPick: (m: ApprovalMode) => void;
  onClose: () => void;
}) {
  const label = PROVIDERS[s.provider].label;
  return (
    <Sheet
      title={
        <>
          Approval mode<div className="t3 xs">This session · {label}</div>
        </>
      }
      onClose={onClose}
      gap="2px"
      testId="ph-mode"
    >
      {MODE_ORDER.map((k) => {
        const map = info?.modes.find((m) => m.mode === k);
        const off = !!map && map.native === null;
        return (
          <button
            type="button"
            key={k}
            disabled={off}
            className={`mi psheet${k === s.mode ? ' on' : ''}${k === 'yolo' ? ' yolo' : ''}${off ? ' off' : ''}`}
            onClick={() => k !== s.mode && onPick(k)}
          >
            <Icon name={MODES[k].icon} size="s" />
            <div>
              <b className="sm">{MODES[k].label}</b>
              <div className="t3 xs">
                {off ? (map?.note ?? `${label} has no ${MODES[k].label.toLowerCase()} mode`) : MODES[k].desc}
              </div>
            </div>
            <span className="m">
              {k === s.mode && (
                <span className="acc">
                  <Icon name="check" size="s" />
                </span>
              )}
            </span>
          </button>
        );
      })}
      {s.backend === 'claude-native' && (
        <p className="t2 sm psheet-ft">
          Messages and approvals from this native session go to the desktop terminal.
        </p>
      )}
      <div className="t3 xs psheet-ft">
        Default for new sessions is set on your computer, in Settings → Approvals.
      </div>
    </Sheet>
  );
}

export function YoloSheet({
  s,
  onConfirm,
  onCancel,
}: {
  s: SessionSummary;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const label = PROVIDERS[s.provider].label;
  return (
    <Sheet
      title={
        <span className="row">
          <Glyph icon="bolt" tone="bad" size="l" />
          Turn on Yolo?
        </span>
      }
      onClose={onCancel}
      testId="ph-yolo-confirm"
    >
      <div className="t2 sm">
        {label} will edit, run commands and use the network <b>without asking</b>. You’ll get no approval
        requests for “{s.title}”.
      </div>
      <div className="stack t2 xs gap-1h">
        <div className="row">
          <Icon name="undo" size="s" />
          Edits stay revertible on the desktop
        </div>
        <div className="row">
          <span className="bad-t">
            <Icon name="warn" size="s" />
          </span>
          Commands can’t be undone
        </div>
        <div className="row">
          <Icon name="hub" size="s" />
          Sub-sessions it starts run in Yolo too
        </div>
      </div>
      <button
        type="button"
        className="btn lg block danger fillb"
        onClick={onConfirm}
        data-testid="ph-yolo-on"
      >
        <Icon name="bolt" size="s" />
        Turn on Yolo
      </button>
      <button type="button" className="btn lg block ghost" onClick={onCancel}>
        Cancel
      </button>
    </Sheet>
  );
}
