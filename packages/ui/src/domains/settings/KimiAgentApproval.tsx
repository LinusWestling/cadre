import { useSavedSwitch } from '../../api/savedSwitch.ts';
import { SwitchFailed, Toggle } from '../../design/controls.tsx';
import { useApp } from '../../state/app.tsx';
import { useSettings } from './data.ts';

/**
 * The D39 opt-in: let orchestrating sessions start Kimi and answer its permission requests. Off until the
 * user switches it on. One saved setting (hub.kimiAgentApproval), shown in Settings → Approvals and the phone profile, kept in sync by `settings.changed`.
 */
export function KimiAgentApproval({
  className = 'row',
  testId = 'kimi-agent-approval',
}: {
  className?: string;
  testId?: string;
}) {
  const { api } = useApp();
  const { settings } = useSettings();
  const saved = settings?.hub.kimiAgentApproval === true;
  const { on, flip, failed } = useSavedSwitch('hub.kimiAgentApproval', saved, (enabled) =>
    api.call('hub.kimiAgentApproval.set', { enabled }),
  );
  return (
    <div className={className} data-testid={testId}>
      <span className="stack grow" style={{ gap: 2 }}>
        <span className="sm">Let agents approve Kimi</span>
        <span className="t3 xs">
          An orchestrating session may start Kimi and answer its permission requests without asking you.
          Kimi&apos;s terms allow interactive personal use only, so this can get the account suspended.
        </span>
        <SwitchFailed failed={failed} />
      </span>
      <Toggle on={on} onChange={flip} label="Let agents approve Kimi" disabled={!settings} />
    </div>
  );
}
